// Staff-only isolated recovery witness. In production the independent
// maintenance gate MUST already be closed before exporting/restoring.
// No automatic reopen, no claim of recovery beyond the last witnessed state.
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const digest=async s=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))));
// One SQLite read snapshot. Include identities, revocations, seals, receipt
// history and current head; do not publish raw rows or keys. Production must
// page/stream under the independently closed gate to respect D1 result limits.
export async function recoveryWitness(db,{maintenanceClosed=false}={}){
 if(maintenanceClosed!==true)throw Error('受付を停止してから保全してください');
 const data=await db.prepare(`SELECT json_object(
  'rounds',(SELECT json_group_array(json_object('round',round_id,'catalog',catalog_id,'version',version,'sync',sync,'body',catalog)) FROM (SELECT * FROM portal_round ORDER BY round_id)),
  'categories',(SELECT json_group_array(json_object('round',round_id,'category',category,'closes',closes_at,'closed',closed,'sent',sent,'seal',seal_id)) FROM (SELECT * FROM portal_category ORDER BY round_id,category)),
  'identities',(SELECT json_group_array(json_object('subject',subject,'name',name,'generation',generation,'invite',invite_hash,'expires',expires,'device',device_hash)) FROM (SELECT * FROM portal_identity ORDER BY subject)),
  'orders',(SELECT json_group_array(json_object('order',order_id,'round',round_id,'subject',subject,'revision',revision,'receipt',current_receipt)) FROM (SELECT * FROM portal_order ORDER BY order_id)),
  'requests',(SELECT json_group_array(json_object('request',request_id,'order',order_id,'revision',revision,'fingerprint',fingerprint,'receipt',receipt)) FROM (SELECT * FROM portal_request ORDER BY request_id))
 ) value`).bind().first();
 if(!data?.value)throw Error('保全記録を確認できません');
 return {schema:1,digest:await digest(data.value)};
}
export async function compareRecovery(db,externalWitness,options){
 if(externalWitness?.schema!==1||!/^[a-f0-9]{64}$/.test(externalWitness.digest||''))return {matches:false,reopen:false,reason:'独立した保全記録がありません'};
 const current=await recoveryWitness(db,options);
 return {matches:current.digest===externalWitness.digest,reopen:false,
  reason:current.digest===externalWitness.digest?'保全時点との一致のみ。後続受付・送付・金銭記録の照合が必要です':'受付・失効・送付状態を照合するまで停止してください'};
}
