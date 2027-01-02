import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture,demoNow} from '../portal/fixture.js';
import {previewBatch,applyBatch} from '../portal/import.js';
import {identityState,issueIdentity,revokeIdentity,activateIdentity,authenticatedSubmit,authenticatedReceipt,verifiedBatch,prepareSeal,acknowledgeSeal} from '../portal/identity-candidate.js';
import {CAS_SCHEMA,CAS_READ,CAS_UPDATE,mutateCAS} from '../portal/cas-candidate.js';
const fresh=()=>identityState(fixture().portal);
const token=()=>randomBytes(32).toString('hex');
const issue=async(s,name='購入者A',subject=randomUUID(),expectedGeneration=0)=>issueIdentity(s,{subject,name,expectedGeneration,now:demoNow});
async function activate(s,i,device=token()){
 const a=await activateIdentity(s,{...i,device,now:demoNow});
 return {credentials:{subject:i.subject,device,generation:i.generation},orderId:a.orderId};
}
function body(s,a,expected=0,changes={bread:{lines:[{id:'walnut',qty:2}],pause:false,note:''}}){
 return {requestId:randomUUID(),orderId:a.orderId,catalogId:s.portal.catalog.id,version:s.portal.catalog.version,expected,changes};
}
function store(db){
 db.exec(CAS_SCHEMA);
 return {read:async scope=>db.prepare(CAS_READ).get(scope),matches:async(scope,rev)=>db.prepare(CAS_READ).get(scope)?.revision===rev,compareWrite:async(scope,rev,value)=>db.prepare(CAS_UPDATE).run(value,scope,rev).changes===1};
}
test('one-time invitation, lost activation response, no second device or plaintext secrets',async()=>{
 const s=fresh(),i=await issue(s),a=await activate(s,i);
 assert.deepEqual(await activate(s,i,a.credentials.device),a);
 await assert.rejects(activate(s,i),/確認できません/);
 await assert.rejects(activateIdentity(s,{...i,device:i.invite,now:demoNow}),/確認できません/);
 assert.ok(!JSON.stringify(s).includes(i.invite));assert.ok(!JSON.stringify(s).includes(a.credentials.device));
 const expired=await issue(s,'購入者B');
 await assert.rejects(activateIdentity(s,{...expired,device:token(),now:expired.expires+1}),/確認できません/);
});
test('identity gates names, round, other order, request replay, and pause',async()=>{
 const s=fresh(),a=await activate(s,await issue(s)),b=await activate(s,await issue(s,'購入者B'));
 const p=body(s,a,0,{bread:{lines:[],pause:true,note:''}});
 const receipt=await authenticatedSubmit(s,a.credentials,p,demoNow);
 assert.equal(receipt.name,'購入者A');
 assert.deepEqual(await authenticatedSubmit(s,a.credentials,p,demoNow),receipt);
 assert.equal(s.portal.history.length,1);
 await assert.rejects(authenticatedSubmit(s,b.credentials,p,demoNow),/確認できません/);
 await assert.rejects(authenticatedReceipt(s,b.credentials,a.orderId),/確認できません/);
 await assert.rejects(authenticatedSubmit(s,a.credentials,{...p,name:'購入者B'},demoNow),/確認できません/);
 assert.equal((await authenticatedReceipt(s,a.credentials,a.orderId)).revision,1);
 s.portal.catalog.roundId='different';
 await assert.rejects(authenticatedReceipt(s,a.credentials,a.orderId),/確認できません/);
});
test('revoke and reissue preserve receipt and reject old credentials and stale staff operation',async()=>{
 const s=fresh(),i=await issue(s),a=await activate(s,i),p=body(s,a);
 await authenticatedSubmit(s,a.credentials,p,demoNow);
 const {generation}=revokeIdentity(s,{subject:i.subject,expectedGeneration:1});
 await assert.rejects(authenticatedReceipt(s,a.credentials,a.orderId),/確認できません/);
 await assert.rejects(issue(s,'購入者A',i.subject,1),/再確認/);
 const next=await issue(s,'購入者A',i.subject,generation),b=await activate(s,next);
 assert.equal(b.orderId,a.orderId);
 assert.equal((await authenticatedReceipt(s,b.credentials,b.orderId)).revision,1);
 assert.deepEqual(await authenticatedSubmit(s,b.credentials,p,demoNow),s.portal.history[0]);
 assert.equal(s.portal.history.length,1);
 await assert.rejects(authenticatedSubmit(s,a.credentials,p,demoNow),/確認できません/);
});
test('verified identity mapping feeds existing pause importer, not name guessing',async()=>{
 const f=fixture(),s=identityState(f.portal),i=await issue(s),a=await activate(s,i);
 await authenticatedSubmit(s,a.credentials,body(s,a,0,{bread:{lines:[],pause:true,note:''}}),demoNow);
 prepareSeal(s,{category:'bread',sealId:randomUUID(),expectedVersion:1});
 assert.throws(()=>verifiedBatch(s,'bread',demoNow,{}),/対応/);
 const {batch,mapping,pauseVerified}=verifiedBatch(s,'bread',demoNow,{[i.subject]:'sample-a'});
 const opts={mapping,pauseVerified,fixed:f.fixed};
 const p=previewBatch(f.state,batch,s.portal.catalog,opts);
 assert.equal(p.held.length,0);assert.equal(p.changes.length,1);assert.equal(p.changes[0].after,0);
 const next=applyBatch(f.state,batch,s.portal.catalog,opts,p);
 assert.equal(next.rounds[0].orders['sample-a'].quantities.walnut,0);
 assert.deepEqual(next.buyers,f.state.buyers);
 assert.equal(next.rounds[0].orders['sample-b'].quantities.cookie,1);
});
test('SQLite CAS closes before stale submit; uncertain seal replay cannot reopen; other category remains open',async()=>{
 const db=new DatabaseSync(':memory:');const st=store(db),s=fresh(),i=await issue(s),a=await activate(s,i);
 db.prepare('INSERT INTO isolated_portal VALUES(?,?,?)').run('r',0,JSON.stringify(s));
 const p=body(s,a),seal={category:'bread',sealId:randomUUID(),expectedVersion:1};
 let resume,ready;const gate=new Promise(r=>resume=r),read=new Promise(r=>ready=r);let first=true;
 const late=mutateCAS(st,'r',async d=>{const result=await authenticatedSubmit(d,a.credentials,p,demoNow);if(first){first=false;ready();await gate;}return result;});
 await read;await mutateCAS(st,'r',d=>prepareSeal(d,seal));resume();
 await assert.rejects(late,/更新|受付終了/);
 await mutateCAS(st,'r',d=>prepareSeal(d,seal));
 assert.deepEqual(await mutateCAS(st,'r',d=>acknowledgeSeal(d,seal)),{category:'bread',sealId:seal.sealId,closed:true});
 let current=JSON.parse((await st.read('r')).body);assert.equal(current.portal.history.length,0);
 await mutateCAS(st,'r',d=>authenticatedSubmit(d,a.credentials,body(current,a,0,{sweets:{lines:[{id:'cookie',qty:1}],pause:false,note:''}}),demoNow));
 current=JSON.parse((await st.read('r')).body);assert.equal(current.portal.history.length,1);assert.equal(current.portal.catalog.categories.find(x=>x.id==='bread').closed,true);db.close();
});
test('concurrent distinct request revisions cannot overwrite; response loss and restart remain idempotent',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'portal-cas-')),path=join(dir,'test.db');let db=new DatabaseSync(path);
 try{
 const st=store(db),s=fresh(),a=await activate(s,await issue(s));
 db.prepare('INSERT INTO isolated_portal VALUES(?,?,?)').run('r',0,JSON.stringify(s));
 const p=body(s,a),q=body(s,a);
 const results=await Promise.allSettled([mutateCAS(st,'r',d=>authenticatedSubmit(d,a.credentials,p,demoNow)),mutateCAS(st,'r',d=>authenticatedSubmit(d,a.credentials,q,demoNow))]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 const accepted=results[0].status==='fulfilled'?p:q;
 db.close();db=new DatabaseSync(path);const restarted=store(db);
 const saved=await restarted.read('r');
 const receipt=await mutateCAS(restarted,'r',d=>authenticatedSubmit(d,a.credentials,accepted,demoNow));
 assert.equal(receipt.revision,1);assert.equal((await restarted.read('r')).revision,saved.revision);
 assert.equal(JSON.parse(saved.body).portal.history.length,1);
 await mutateCAS(restarted,'r',d=>{d.sync='unknown'});
 await assert.rejects(mutateCAS(restarted,'r',d=>authenticatedSubmit(d,a.credentials,accepted,demoNow)),/確認中/);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('two identities mapped to one buyer are held, not silently counted twice',async()=>{
 const s=fresh(),i=await issue(s),j=await issue(s),a=await activate(s,i),b=await activate(s,j);
 await authenticatedSubmit(s,a.credentials,body(s,a),demoNow);
 await authenticatedSubmit(s,b.credentials,body(s,b),demoNow);
 prepareSeal(s,{category:'bread',sealId:randomUUID(),expectedVersion:1});
 assert.throws(()=>verifiedBatch(s,'bread',demoNow,{[i.subject]:'sample-a',[j.subject]:'sample-a'}),/複数の登録/);
});
