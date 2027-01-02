import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {fixture} from '../portal/fixture.js';
import {d1Candidate} from '../portal/d1-store-candidate.js';
const schema=readFileSync(new URL('../portal/d1-schema-candidate.sql',import.meta.url),'utf8');
const token=()=>randomBytes(32).toString('hex');
// Mimic D1's prepare/bind/first/all/run surface, not Cloudflare infrastructure.
const binding=db=>({prepare:sql=>({bind:(...args)=>({
 first:async()=>db.prepare(sql).get(...args)??null,
 all:async()=>({results:db.prepare(sql).all(...args)}),
 run:async()=>({meta:{changes:db.prepare(sql).run(...args).changes}})
})})});
const init=(db,roundId='demo-round')=>{
 const c=structuredClone(fixture().portal.catalog);c.roundId=roundId;c.id='catalog-'+roundId;
 for(const x of c.categories){x.closesAt=new Date(Date.now()+86400000).toISOString();x.closed=false;x.sent=false;}
 db.prepare("INSERT INTO portal_round VALUES(?,?,?,'ready',?)").run(roundId,c.id,c.version,JSON.stringify(c));
 for(const x of c.categories)db.prepare('INSERT INTO portal_category VALUES(?,?,?,0,0,NULL)').run(roundId,x.id,Date.parse(x.closesAt));
 return c;
};
function setup(path=':memory:'){
 const db=new DatabaseSync(path);db.exec(schema);const catalog=init(db);
 const api=d1Candidate(binding(db),{writeEnabled:()=>true});
 return {db,catalog,api};
}
async function enrolled(api,name='架空購入者A'){
 const subject=randomUUID(),i=await api.issue({subject,name}),device=token();
 const a=await api.activate({subject,invite:i.invite,device});
 return {cred:{subject,generation:a.generation,device},i};
}
const bread=(qty=2)=>({bread:{lines:[{id:'walnut',qty}],pause:false,note:''}});
const sweets=()=>({sweets:{lines:[{id:'cookie',qty:1}],pause:false,note:''}});
const body=(c,orderId,expected=0,changes=bread())=>({requestId:randomUUID(),orderId,catalogId:c.id,version:c.version,expected,changes});
const count=(db,table)=>db.prepare('SELECT count(*) n FROM '+table).get().n;
test('one stored identity can use a later round without re-enrolling; access and receipts are round-specific',async()=>{
 const {db,catalog,api}=setup();try{
 const {cred,i}=await enrolled(api),other=await enrolled(api,'架空購入者B');
 assert.deepEqual(await api.activate({subject:cred.subject,invite:i.invite,device:cred.device}),{subject:cred.subject,generation:1,name:'架空購入者A'});
 await assert.rejects(api.activate({subject:cred.subject,invite:i.invite,device:token()}),/確認できません/);
 const a=await api.openOrder(catalog.roundId,cred);assert.deepEqual(await api.openOrder(catalog.roundId,cred),a);
 const c2=init(db,'next-round'),b=await api.openOrder(c2.roundId,cred);
 assert.notEqual(a.order_id,b.order_id);
 const p=body(catalog,a.order_id),r=await api.send(cred,p);
 assert.equal(r.sections.bread.lines[0].qty,2);
 assert.deepEqual(await api.send(cred,p),r);assert.equal(count(db,'portal_request'),1);
 await assert.rejects(api.receipt(a.order_id,other.cred),/確認できません/);
 await assert.rejects(api.send(cred,{...p,orderId:b.order_id}),/更新/);
 await api.send(cred,body(c2,b.order_id,0,sweets()));
 assert.equal((await api.receipt(a.order_id,cred)).sections.sweets,undefined);
 assert.equal(count(db,'portal_request'),2);
 const stored=JSON.stringify(db.prepare('SELECT * FROM portal_identity').all());
 assert.ok(!stored.includes(i.invite)&&!stored.includes(cred.device));
 }finally{db.close();}
});
test('competing multi-category requests do not partially commit; same request replay is exactly once',async()=>{
 const {db,catalog,api}=setup();try{
 const {cred}=await enrolled(api),a=await api.openOrder(catalog.roundId,cred);
 const p=body(catalog,a.order_id,0,{...bread(),...sweets()}),q=body(catalog,a.order_id,0,bread(3));
 let resolve,ready;const gate=new Promise(r=>resolve=r),entered=new Promise(r=>ready=r);
 const slow=d1Candidate(binding(db),{writeEnabled:()=>true,beforeCommit:async()=>{ready();await gate;}});
 const late=slow.send(cred,p);await entered;
 const saved=await api.send(cred,q);resolve();
 await assert.rejects(late,/更新/);assert.equal(count(db,'portal_request'),1);
 assert.deepEqual(await api.receipt(a.order_id,cred),saved);assert.equal(saved.sections.sweets,undefined);
 const changed=body(catalog,a.order_id,1,sweets());
 const [x,y]=await Promise.all([api.send(cred,changed),api.send(cred,changed)]);
 assert.deepEqual(x,y);assert.equal(count(db,'portal_request'),2);
 assert.equal(x.sections.bread.lines[0].qty,3);assert.equal(x.sections.sweets.lines[0].qty,1);
 assert.throws(()=>db.prepare("UPDATE portal_request SET fingerprint=?").run('a'.repeat(64)),/immutable/);
 assert.throws(()=>db.prepare("DELETE FROM portal_request").run(),/immutable/);
 }finally{db.close();}
});
test('seal and database deadline reject stale screen writes; an independent category continues',async()=>{
 const {db,catalog,api}=setup();try{
 const {cred}=await enrolled(api),a=await api.openOrder(catalog.roundId,cred);
 const p=body(catalog,a.order_id,0,{...bread(),...sweets()});
 const seal={roundId:catalog.roundId,category:'bread',sealId:randomUUID(),expectedVersion:catalog.version};
 const slow=d1Candidate(binding(db),{writeEnabled:()=>true,beforeCommit:()=>api.seal(seal)});
 await assert.rejects(slow.send(cred,p),/更新/);
 assert.equal(count(db,'portal_request'),0);
 assert.deepEqual(await api.seal(seal),{category:'bread',sealId:seal.sealId,closed:true});
 assert.equal(db.prepare('SELECT version FROM portal_round').get().version,catalog.version+1);
 const c={...catalog,version:catalog.version+1};
 const r=await api.send(cred,body(c,a.order_id,0,sweets()));
 assert.equal(r.sections.bread,undefined);assert.equal(r.sections.sweets.lines[0].qty,1);
 const expired=d1Candidate(binding(db),{writeEnabled:()=>true,beforeCommit:async()=>db.prepare("UPDATE portal_category SET closes_at=? WHERE category='sweets'").run(Date.now()-1)});
 await assert.rejects(expired.send(cred,body(c,a.order_id,1,{sweets:{lines:[],pause:true,note:''}})),/更新/);
 assert.equal(count(db,'portal_request'),1);
 }finally{db.close();}
});
test('revocation during write blocks old device; reissue preserves accepted order without a duplicate',async()=>{
 const {db,catalog,api}=setup();try{
 const {cred}=await enrolled(api),a=await api.openOrder(catalog.roundId,cred);
 const p=body(catalog,a.order_id);const r=await api.send(cred,p);
 const slow=d1Candidate(binding(db),{writeEnabled:()=>true,beforeCommit:()=>api.revoke({subject:cred.subject,expectedGeneration:cred.generation})});
 await assert.rejects(slow.send(cred,body(catalog,a.order_id,1,bread(3))),/更新/);
 await assert.rejects(api.receipt(a.order_id,cred),/確認できません/);
 await assert.rejects(api.issue({subject:cred.subject,name:'架空購入者A',expectedGeneration:1}),/再確認/);
 const i=await api.issue({subject:cred.subject,name:'架空購入者A',expectedGeneration:2}),device=token();
 await api.activate({subject:cred.subject,invite:i.invite,device});
 const next={subject:cred.subject,generation:3,device};
 assert.deepEqual(await api.receipt(a.order_id,next),r);
 assert.deepEqual(await api.send(next,p),r);
 assert.equal(count(db,'portal_request'),1);
 }finally{db.close();}
});
test('loss of response and restart preserves original receipt; independent maintenance gate fails closed',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'portal-d1-')),path=join(dir,'candidate.db');let db;
 try{
 const x=setup(path);db=x.db;const {cred}=await enrolled(x.api),a=await x.api.openOrder(x.catalog.roundId,cred);
 const p=body(x.catalog,a.order_id),r=await x.api.send(cred,p);db.close();
 db=new DatabaseSync(path);
 const stopped=d1Candidate(binding(db));await assert.rejects(stopped.send(cred,p),/確認中/);
 const active=d1Candidate(binding(db),{writeEnabled:()=>true});
 assert.deepEqual(await active.send(cred,p),r);assert.equal(count(db,'portal_request'),1);
 db.prepare("UPDATE portal_round SET sync='unknown'").run();
 await assert.rejects(active.send(cred,body(x.catalog,a.order_id,1,bread(3))),/確認中/);
 assert.equal(count(db,'portal_request'),1);
 }finally{db?.close();rmSync(dir,{recursive:true,force:true});}
});

test('old backup cannot undo later receipts, seal or device revocation; matching witness does not auto-reopen',async()=>{
 const {recoveryWitness,compareRecovery}=await import('../portal/d1-recovery-candidate.js');
 const dir=mkdtempSync(join(tmpdir(),'portal-recover-')),path=join(dir,'live.db'),old=join(dir,'old.db'),latest=join(dir,'latest.db');
 let db,restored;
 try{
 const x=setup(path);db=x.db;const {cred}=await enrolled(x.api),a=await x.api.openOrder(x.catalog.roundId,cred);
 db.close();copyFileSync(path,old);db=new DatabaseSync(path);
 const api=d1Candidate(binding(db),{writeEnabled:()=>true});
 await api.send(cred,body(x.catalog,a.order_id));
 await api.seal({roundId:x.catalog.roundId,category:'bread',sealId:randomUUID(),expectedVersion:x.catalog.version});
 await api.revoke({subject:cred.subject,expectedGeneration:cred.generation});
 await assert.rejects(recoveryWitness(binding(db)),/受付を停止/);
 const witness=await recoveryWitness(binding(db),{maintenanceClosed:true});
 assert.deepEqual(Object.keys(witness).sort(),['digest','schema']);
 db.close();db=null;copyFileSync(path,latest);
 restored=new DatabaseSync(old);
 const stale=await compareRecovery(binding(restored),witness,{maintenanceClosed:true});
 assert.equal(stale.matches,false);assert.equal(stale.reopen,false);
 const blocked=d1Candidate(binding(restored));await assert.rejects(blocked.send(cred,body(x.catalog,a.order_id)),/確認中/);
 restored.close();restored=new DatabaseSync(latest);
 const match=await compareRecovery(binding(restored),witness,{maintenanceClosed:true});
 assert.equal(match.matches,true);assert.equal(match.reopen,false);
 assert.equal((await compareRecovery(binding(restored),null,{maintenanceClosed:true})).reopen,false);
 }finally{db?.close();restored?.close();rmSync(dir,{recursive:true,force:true});}
});

test('synthetic 80 households x 3 revisions: indexed per-order data, bounded receipt rows, no lost revisions',async t=>{
 const {db,catalog,api}=setup();try{
 const start=performance.now();
 for(let i=0;i<80;i++){
  const {cred}=await enrolled(api,'架空購入者'+i),a=await api.openOrder(catalog.roundId,cred);
  await api.send(cred,body(catalog,a.order_id,0,{...bread(),...sweets()}));
  await api.send(cred,body(catalog,a.order_id,1,bread(3)));
  await api.send(cred,body(catalog,a.order_id,2,{sweets:{lines:[],pause:true,note:'架空の変更'}}));
 }
 assert.equal(count(db,'portal_order'),80);assert.equal(count(db,'portal_request'),240);
 assert.equal(db.prepare('SELECT count(*) n FROM portal_order WHERE revision=3').get().n,80);
 const max=db.prepare('SELECT max(length(CAST(receipt AS BLOB))) n FROM portal_request').get().n;
 const size=db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size;
 const plan=db.prepare('EXPLAIN QUERY PLAN SELECT current_receipt FROM portal_order WHERE order_id=?').all('sample').map(x=>x.detail).join(' ');
 assert.match(plan,/SEARCH.*INDEX/);
 assert.ok(max<1500000);
 t.diagnostic('local SQLite only: database '+size+' bytes, largest receipt '+max+' bytes, '+Math.round(performance.now()-start)+' ms total');
 }finally{db.close();}
});
