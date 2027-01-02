// Provider-independent SQL adapter candidate. Use a primary-consistent session.
// Credential issue, seal, provisioning and checkpoints are staff-only methods;
// never expose this object directly to buyers or the existing accounting DB.
import {submit} from './protocol.js';
const fail=m=>{throw Error(m)};
const denied=()=>fail('受付情報を確認できません');
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const token=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const random=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
const hash=async s=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))));
const dbNow="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const authorizedSQL='i.subject=? AND i.generation=? AND i.device_hash=?';
const bodyLimit=1500000;
const bytes=s=>new TextEncoder().encode(s).length;
export function d1Candidate(db,{clock=Date.now,writeEnabled=()=>false,beforeCommit=async()=>{}}={}){
 const first=(sql,...p)=>db.prepare(sql).bind(...p).first();
 const run=(sql,...p)=>db.prepare(sql).bind(...p).run();
 const all=async(sql,...p)=>(await db.prepare(sql).bind(...p).all()).results;
 const check=()=>{if(writeEnabled()!==true)fail('受付状態を確認中です');};
 const credentials=async c=>{
  if(!uuid(c?.subject)||!Number.isSafeInteger(c?.generation)||!token(c?.device))denied();
  return [c.subject,c.generation,await hash(c.device)];
 };
 async function issue({subject,name,expectedGeneration=0,ttl=86400000}){
  check();if(!uuid(subject)||typeof name!=='string'||!name.trim()||name.length>80||!Number.isSafeInteger(expectedGeneration)||expectedGeneration<0||!Number.isSafeInteger(ttl)||ttl<1||ttl>604800000)fail('登録条件を確認してください');
  const invite=random(),digest=await hash(invite),expires=clock()+ttl;
  const r=await first(`INSERT INTO portal_identity(subject,name,generation,invite_hash,expires,device_hash)
    SELECT ?,?,1,?,?,NULL WHERE ?=0 OR EXISTS(SELECT 1 FROM portal_identity WHERE subject=? AND generation=? AND name=?)
    ON CONFLICT(subject) DO UPDATE SET generation=portal_identity.generation+1,invite_hash=excluded.invite_hash,expires=excluded.expires,device_hash=NULL
    WHERE portal_identity.generation=? AND portal_identity.name=excluded.name RETURNING generation`,
    subject,name,digest,expires,expectedGeneration,subject,expectedGeneration,name,expectedGeneration);
  if(!r)fail('登録状態を再確認してください');
  return {subject,invite,generation:r.generation,expires};
 }
 async function activate({subject,invite,device}){
  check();if(!uuid(subject)||!token(invite)||!token(device)||invite===device)denied();
  const [inviteHash,deviceHash]=await Promise.all([hash(invite),hash(device)]);
  const row=await first(`UPDATE portal_identity SET device_hash=?
    WHERE subject=? AND invite_hash=? AND expires>=max(?,${dbNow})
    AND (device_hash IS NULL OR device_hash=?) RETURNING subject,generation,name`,
    deviceHash,subject,inviteHash,clock(),deviceHash);
  if(!row)denied();
  return {...row};
 }
 async function revoke({subject,expectedGeneration}){
  check();const row=await first('UPDATE portal_identity SET generation=generation+1,device_hash=NULL,invite_hash=NULL,expires=0 WHERE subject=? AND generation=? RETURNING generation',subject,expectedGeneration);
  if(!row)fail('登録状態を再確認してください');return {...row};
 }
 async function openOrder(roundId,cred){
  check();const auth=await credentials(cred);
  // An enrolled device may open later rounds without a fresh invitation.
  // Each round gets its own order ID; not one shared editable order.
  await run(`INSERT INTO portal_order(order_id,round_id,subject)
   SELECT ?,r.round_id,i.subject FROM portal_round r JOIN portal_identity i ON ${authorizedSQL}
   WHERE r.round_id=? AND r.sync='ready'
   ON CONFLICT(round_id,subject) DO NOTHING`,crypto.randomUUID(),...auth,roundId);
  const row=await first(`SELECT o.order_id,o.revision FROM portal_order o JOIN portal_identity i ON i.subject=o.subject
   WHERE o.round_id=? AND ${authorizedSQL}`,roundId,...auth);
  if(!row)denied();return {...row};
 }
 const context=(orderId,auth)=>first(`SELECT o.*,i.name,r.catalog,r.catalog_id,r.version,r.sync
   FROM portal_order o JOIN portal_identity i ON i.subject=o.subject JOIN portal_round r ON r.round_id=o.round_id
   WHERE o.order_id=? AND ${authorizedSQL}`,orderId,...auth);
 async function receipt(orderId,cred){
  const row=await context(orderId,await credentials(cred));if(!row||!row.current_receipt)denied();
  return JSON.parse(row.current_receipt);
 }
 async function replay(requestId,orderId,auth,fingerprint){
  const r=await first(`SELECT q.receipt,q.fingerprint FROM portal_request q JOIN portal_order o ON o.order_id=q.order_id
    JOIN portal_identity i ON i.subject=o.subject WHERE q.request_id=? AND q.order_id=? AND ${authorizedSQL}`,requestId,orderId,...auth);
  if(!r)return null;if(r.fingerprint!==fingerprint)fail('送信識別情報が重複しています');return JSON.parse(r.receipt);
 }
 async function send(cred,body){
  check();if(!uuid(body?.orderId)||!uuid(body?.requestId)||bytes(JSON.stringify(body))>100000)fail('注文内容を確認してください');
  const auth=await credentials(cred),row=await context(body.orderId,auth);
  if(!row||body.name!==undefined&&body.name!==row.name)denied();
  if(row.sync!=='ready')fail('受付状態を確認中です');
  const clean={requestId:body.requestId,orderId:body.orderId,name:row.name,catalogId:body.catalogId,version:body.version,expected:body.expected,changes:body.changes};
  const fingerprint=await hash(JSON.stringify(clean));
  const prior=await replay(body.requestId,body.orderId,auth,fingerprint);if(prior)return prior;
  const catalog=JSON.parse(row.catalog);catalog.version=row.version;
  const cats=await all('SELECT * FROM portal_category WHERE round_id=?',row.round_id);
  catalog.categories=catalog.categories.map(c=>{const x=cats.find(y=>y.category===c.id);if(!x)fail('受付状態を確認できません');return {...c,closesAt:new Date(x.closes_at).toISOString(),closed:!!x.closed,sent:!!x.sent};});
  // Reuse the exact existing validation; load only this order, not the roster.
  const portal={catalog,orders:{},requests:{},history:[]};
  if(row.current_receipt)portal.orders[body.orderId]={...JSON.parse(row.current_receipt),secretHash:auth[2]};
  const result=submit(portal,clean,auth[2],clock()),payload=JSON.stringify(result),categories=JSON.stringify(Object.keys(body.changes));
  if(bytes(payload)>=bodyLimit)fail('注文内容が大きすぎます');
  await beforeCommit();check();
  // Deadline, seal, version, identity revocation and revision are enforced
  // again inside the single SQL write (database clock, not stale browser time).
  const saved=await first(`INSERT INTO portal_request(request_id,order_id,revision,fingerprint,receipt)
   SELECT ?,o.order_id,o.revision+1,?,? FROM portal_order o JOIN portal_identity i ON i.subject=o.subject
   JOIN portal_round r ON r.round_id=o.round_id
   WHERE o.order_id=? AND ${authorizedSQL} AND o.revision=? AND r.version=? AND r.catalog_id=? AND r.sync='ready'
   AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN portal_category c ON c.round_id=r.round_id AND c.category=j.value
     WHERE c.category IS NULL OR c.closed=1 OR c.sent=1 OR c.closes_at<=max(?,${dbNow}))
   ON CONFLICT(request_id) DO NOTHING RETURNING receipt`,
   body.requestId,fingerprint,payload,body.orderId,...auth,body.expected,body.version,body.catalogId,categories,clock());
  if(saved)return JSON.parse(saved.receipt);
  const duplicate=await replay(body.requestId,body.orderId,auth,fingerprint);if(duplicate)return duplicate;
  fail('受付状態が更新されました。再確認してください');
 }
 async function seal({roundId,category,sealId,expectedVersion}){
  check();if(!uuid(sealId))fail('受付停止識別情報を確認してください');
  const current=()=>first('SELECT seal_id,closed,sent FROM portal_category WHERE round_id=? AND category=?',roundId,category);
  const existing=await current();if(existing?.seal_id===sealId&&existing.closed)return {category,sealId,closed:true};
  const saved=await first(`UPDATE portal_category SET closed=1,seal_id=? WHERE round_id=? AND category=?
   AND seal_id IS NULL AND sent=0 AND EXISTS(SELECT 1 FROM portal_round r WHERE r.round_id=portal_category.round_id AND r.version=? AND r.sync='ready') RETURNING seal_id`,sealId,roundId,category,expectedVersion);
  const latest=saved||await current();
  if(latest?.seal_id!==sealId)fail('最新の受付状態を確認してください');
  return {category,sealId,closed:true};
 }
 return {issue,activate,revoke,openOrder,receipt,send,seal};
}
