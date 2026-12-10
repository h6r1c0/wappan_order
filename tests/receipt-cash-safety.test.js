import test from 'node:test';import assert from 'node:assert/strict';
import {initialState,newRound,collectionDueItems,validate} from '../src/domain.js';
import {receiveCollection} from '../src/collection-workflow.js';
import {allocateReceivedCash,refundReceivedCash,collectionCashLedger,receiveCashWithKnownClaim,correctReceivedCash} from '../src/receipt-cash.js';
import {snackPlanSignature,saveSnackSection,confirmSnackPlan} from '../src/snack-billing.js';
import fs from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
test('配列の保存順やJSONBキー順で未保存に戻らず、単価・数量の変更は識別する',()=>{const p={label:'おやつ',fiscal:[{lineId:'a',qty:1},{lineId:'b',qty:2}],household:[{buyerId:'a',lineId:'b',qty:1,unitPrice:100},{buyerId:'b',lineId:'a',qty:1,unitPrice:100}],groups:[]};const q={groups:[],household:p.household.slice().reverse().map(x=>Object.fromEntries(Object.entries(x).reverse())),fiscal:p.fiscal.slice().reverse(),label:'おやつ'};assert.equal(snackPlanSignature(p),snackPlanSignature(q));q.household[0].unitPrice=200;assert.notEqual(snackPlanSignature(p),snackPlanSignature(q));});
test('将来請求へ既存現金を明示充当でき、別の受取で重複充当しない。失敗で原本を変えない',()=>{const s=initialState(),old=newRound(s,'2026-09-11'),next=newRound(s,'2026-10-16');s.rounds.push(old,next);next.orders.hori={name:'堀',quantities:{brown:1}};next.products.find(p=>p.id==='brown').price=100;const e=receiveCollection(s,{roundId:old.id,buyerId:'hori',received:200,reason:'多く受け取ったので次回へ預かる'});allocateReceivedCash(s,e.id,[{itemId:`round:${next.id}:hori`,amount:100}],{heldPurpose:'credit'});const e2=receiveCollection(s,{roundId:next.id,buyerId:'hori',received:50,reason:'多く受け取ったので次回へ預かる'}),before=structuredClone(s);assert.throws(()=>allocateReceivedCash(s,e2.id,[{itemId:`round:${next.id}:hori`,amount:50}]),/残額/);assert.deepEqual(s,before);assert.equal(collectionDueItems(s,next.id,'hori').items[0].balance,0);assert.equal(collectionCashLedger(s,next.id,'hori').allocated,100);validate(s);});
test('実返金を請求へ再利用せず、不明な返金元を推測しない',()=>{const s=initialState(),r=newRound(s,'2026-10-16');s.rounds.push(r);const e=receiveCollection(s,{roundId:r.id,buyerId:'hori',received:1150,reason:'多く受け取ったので次回へ預かる'});allocateReceivedCash(s,e.id,[]);refundReceivedCash(s,e.id,{amount:1050,requestId:'once'});assert.throws(()=>refundReceivedCash(s,e.id,{amount:100,requestId:'once'}),/操作番号/);const l=collectionCashLedger(s,r.id,'hori');assert.deepEqual([l.received,l.allocated,l.refunded,l.refundPending],[1150,0,1050,100]);s.collectionEntries.push({id:'old-refund',roundId:r.id,buyerId:'hori',date:r.date,received:-1,adjustment:0,reason:'返金がある'});assert.throws(()=>allocateReceivedCash(s,e.id,[]),/返金履歴/);});
test('旧受取の債権調整は現金に加算せず、再充当前に内訳を確認する',()=>{const s=initialState(),r=newRound(s,'2026-10-16');s.rounds.push(r);r.orders.hori={name:'堀',quantities:{brown:1}};r.products.find(p=>p.id==='brown').price=150;s.collectionEntries.push({id:'legacy',roundId:r.id,buyerId:'hori',date:r.date,received:100,adjustment:50,reason:'旧債権調整'});const l=collectionCashLedger(s,r.id,'hori');assert.deepEqual([l.received,l.allocated],[100,100]);assert.throws(()=>allocateReceivedCash(s,'legacy',[]),/債権調整/);});
test('過去未収400円へ受取500円を一度で充当し、預かり100円を現金原本と分けて保持',()=>{
 const s=initialState(),old=newRound(s,'2026-10-16'),next=newRound(s,'2026-10-30');s.rounds.push(old,next);
 old.orders.hori={name:'堀',quantities:{brown:1}};old.products.find(p=>p.id==='brown').price=400;
 const {entry,applied,held}=receiveCashWithKnownClaim(s,{roundId:next.id,buyerId:'hori',received:500,reason:'多く受け取ったので次回へ預かる',requestId:'one-cash'});
 assert.deepEqual([applied,held],[400,100]);assert.equal(s.collectionEntries.length,1);
 assert.equal(s.collectionAllocations[0].entryId,entry.id);assert.equal(s.collectionAllocations[0].heldPurpose,'credit');
 assert.equal(collectionDueItems(s,next.id,'hori').items.find(x=>x.roundId===old.id).balance,0);
 const ledger=collectionCashLedger(s,next.id,'hori');assert.deepEqual([ledger.received,ledger.allocated,ledger.remaining,ledger.refunded],[500,400,100,0]);
 assert.throws(()=>receiveCashWithKnownClaim(s,{roundId:next.id,buyerId:'hori',received:500,reason:'多く受け取ったので次回へ預かる',requestId:'one-cash'}),/保存済み/);
 const loaded=JSON.parse(JSON.stringify(s));validate(loaded);assert.equal(collectionCashLedger(loaded,next.id,'hori').remaining,100);
});
test('集金後のおやつ100円減額は既存2600円を2500円充当・100円預かりに変更し、別の未収を守る',()=>{
 const s=initialState(),r=newRound(s,'2026-10-16');s.rounds.push(r);
 r.orders.hori={name:'堀',quantities:{brown:1}};r.products.find(p=>p.id==='brown').price=2500;
 const event={id:'snack',roundId:r.id,date:r.date,name:'おやつ用',test:false,entryMode:'round',lines:[{id:'snack-line',name:'おやつ',qty:1,used:1,cost:50}],billing:{label:'おやつ用',fiscal:[],household:[{buyerId:'hori',lineId:'snack-line',qty:1,unitPrice:100}],groups:[]}};
 s.events.push(event);r.eventIds.push(event.id);
 s.receivableItems.push({id:'prior-unpaid',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'7月分は未収'});
 const cash=receiveCollection(s,{roundId:r.id,buyerId:'hori',received:2600,itemId:`round:${r.id}:hori`,reason:'一部しか受け取っていない'});
 assert.equal(collectionCashLedger(s,r.id,'hori').received,2600);
 saveSnackSection(s,event.id,'direct',[],'食べていないおやつ1個を請求から外す');
 confirmSnackPlan(s,event.id,'食べていないおやつ1個を請求から外す');
 allocateReceivedCash(s,cash.id,[{itemId:`round:${r.id}:hori`,amount:2500}],{heldPurpose:'credit',reason:'請求訂正後の100円を次回へ預かる',requestId:'correct-once'});
 const ledger=collectionCashLedger(s,r.id,'hori'),due=collectionDueItems(s,r.id,'hori');
 assert.deepEqual([ledger.received,ledger.allocated,ledger.remaining,ledger.refundPending],[2600,2500,100,0]);
 assert.equal(due.items.find(x=>x.id==='prior-unpaid').balance,1670);
 assert.equal(s.collectionEntries.length,1);assert.equal(event.billingHistory.length,1);
 assert.equal(allocateReceivedCash(s,cash.id,[{itemId:`round:${r.id}:hori`,amount:2500}],{heldPurpose:'credit',reason:'請求訂正後の100円を次回へ預かる',requestId:'correct-once'}).parts[0].amount,2500);
 validate(s);
});
test('訂正済み支払済み確認・旧未収・二回分の受取を分け、1000円の記録だけを実額1100円へ訂正',async()=>{
 const s=initialState(),sep=newRound(s,'2026-09-11',false),oct=newRound(s,'2026-10-16',true),later=newRound(s,'2026-10-30',true);
 s.rounds.push(sep,oct,later);sep.collectionLive=true;oct.collectionLive=true;
 for(const [r,price] of [[sep,1650],[oct,1000],[later,1500]]){r.orders.hori={name:'堀',quantities:{brown:1}};r.products.find(p=>p.id==='brown').price=price;}
 s.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'7月分未収'});
 s.collectionReconciliations.push({id:'old-paid',roundId:sep.id,buyerId:'hori',amount:1650,note:'過去の支払済み確認'});
 (s.collectionCorrections??=[]).push({id:'paid-void',kind:'collectionReconciliations',targetId:'old-paid',roundId:sep.id,buyerId:'hori',reason:'支払済みの確認が誤っていた'});
 const sepId=`round:${sep.id}:hori`,octId=`round:${oct.id}:hori`,laterId=`round:${later.id}:hori`;
 s.collectionEntries.push({id:'sept-cash',roundId:sep.id,buyerId:'hori',date:'2026-10-23',received:1650,adjustment:0,reason:'一部しか受け取っていない',note:'実際の受取'},
  {id:'later-cash',roundId:later.id,buyerId:'hori',date:'2026-11-29',received:1500,adjustment:0,itemId:laterId,reason:'一部しか受け取っていない',note:'実際の受取'},
  {id:'oct-cash',roundId:later.id,buyerId:'hori',date:'2026-11-29',received:1000,adjustment:0,itemId:octId,reason:'全額受取',note:'実際の受取'});
 (s.collectionAllocations??=[]).push({id:'sept-allocation',entryId:'sept-cash',roundId:sep.id,buyerId:'hori',parts:[{itemId:sepId,amount:1650}],held:0,heldPurpose:'credit',reason:'9月分'});
 (s.collectionCases??=[]).push({id:'unrelated-case',roundId:later.id,buyerId:'hori',status:'pending',received:0,reason:'別の確認待ち'});
 assert.equal(collectionDueItems(s,later.id,'hori').items.find(x=>x.id==='july').balance,1670);
 const result=correctReceivedCash(s,'oct-cash',1100,{reason:'受取金額を間違えた',heldPurpose:'credit'});
 assert.deepEqual([result.applied,result.held,result.entry.date],[1000,100,'2026-11-29']);
 const ledger=collectionCashLedger(s,later.id,'hori'),due=collectionDueItems(s,later.id,'hori');
 assert.deepEqual([ledger.received,ledger.allocated,ledger.remaining,ledger.refundPending],[4250,4150,100,0]);
 assert.equal(due.items.find(x=>x.id==='july').balance,1670);
 assert.equal(due.items.find(x=>x.id===octId).balance,0);
 assert.equal(due.items.find(x=>x.id===laterId).balance,0);
 assert.equal(s.collectionCases[0].status,'pending');
 assert.equal(s.collectionCorrections.filter(x=>x.targetId==='oct-cash').length,1);
 assert.equal(correctReceivedCash(s,'oct-cash',1100,{reason:'受取金額を間違えた',heldPurpose:'credit'}).entry.id,result.entry.id);
 assert.throws(()=>correctReceivedCash(s,'oct-cash',1200,{reason:'受取金額を間違えた',heldPurpose:'credit'}),/異なる内容/);
 assert.equal(ledger.receipts.length,3);validate(s);
 const db=new PGlite();
 try{
  await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;");
  const folder=new URL('../supabase/migrations/',import.meta.url);
  for(const name of (await fs.readdir(folder)).filter(x=>x.endsWith('.sql')).sort())await db.exec(await fs.readFile(new URL(name,folder),'utf8'));
  await db.query('select public.wappan_validate($1)',[s]);
 }finally{await db.close();}
});
test('複数請求への充当や実返金がある受取の額訂正は、元の履歴を変更せず個別照合を求める',()=>{
 const s=initialState(),r=newRound(s,'2026-10-16');s.rounds.push(r);
 r.orders.hori={name:'堀',quantities:{brown:1}};r.products.find(p=>p.id==='brown').price=200;
 s.receivableItems.push({id:'prior',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:100,reason:'未払い / 未受取',note:'過去未収'});
 const cash=receiveCollection(s,{roundId:r.id,buyerId:'hori',received:300,reason:'一部しか受け取っていない'});
 allocateReceivedCash(s,cash.id,[{itemId:'prior',amount:100},{itemId:`round:${r.id}:hori`,amount:200}],{heldPurpose:'credit'});
 const before=structuredClone(s);
 assert.throws(()=>correctReceivedCash(s,cash.id,350,{reason:'受取金額を間違えた',heldPurpose:'credit'}),/複数の請求/);
 assert.deepEqual(s,before);
 const other=receiveCollection(s,{roundId:r.id,buyerId:'hori',received:50,reason:'多く受け取ったので次回へ預かる'});
 refundReceivedCash(s,other.id,{amount:20,date:'2026-10-20'});
 const after=structuredClone(s);
 assert.throws(()=>correctReceivedCash(s,other.id,60,{reason:'受取金額を間違えた',heldPurpose:'credit'}),/返金履歴/);
 assert.deepEqual(s,after);
});
test('未収が複数ある受取や既存の預かり金は推測で充当しない',()=>{
 const s=initialState(),old=newRound(s,'2026-10-16'),next=newRound(s,'2026-10-30');s.rounds.push(old,next);
 old.orders.hori={name:'堀',quantities:{brown:1}};old.products.find(p=>p.id==='brown').price=400;
 next.orders.hori={name:'堀',quantities:{brown:1}};next.products.find(p=>p.id==='brown').price=100;
 receiveCashWithKnownClaim(s,{roundId:next.id,buyerId:'hori',received:600,reason:'多く受け取ったので次回へ預かる'});
 assert.equal((s.collectionAllocations||[]).length,0);assert.equal(s.collectionEntries.length,1);
});
test('DB: 現金原本500円・充当400円・預かり100円を同じ保存版で検証',async()=>{
 const db=new PGlite();
 try{
  await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;");
  const folder=new URL('../supabase/migrations/',import.meta.url);
  for(const name of (await fs.readdir(folder)).filter(x=>x.endsWith('.sql')).sort())await db.exec(await fs.readFile(new URL(name,folder),'utf8'));
  const s=initialState(),old=newRound(s,'2026-10-16'),next=newRound(s,'2026-10-30');s.rounds.push(old,next);
  old.orders.hori={name:'堀',quantities:{brown:1}};old.products.find(p=>p.id==='brown').price=400;
  receiveCashWithKnownClaim(s,{roundId:next.id,buyerId:'hori',received:500,reason:'多く受け取ったので次回へ預かる'});
  await db.query('select public.wappan_validate($1)',[s]);
  const invalid=structuredClone(s);invalid.collectionAllocations[0].parts[0].amount=501;
  await assert.rejects(()=>db.query('select public.wappan_validate($1)',[invalid]));
 }finally{await db.close();}
});
