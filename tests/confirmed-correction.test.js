import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,validate,roundRevenue,report} from '../src/domain.js';
import {confirmedCorrectionEligibility,previewConfirmedGroupCorrection,applyConfirmedGroupCorrection} from '../src/confirmed-correction.js';
import {orderReviewAllowed} from '../src/order-review.js';

function fixture(){
 const s=initialState(),r=newRound(s,'2026-11-27');
 s.rounds.push(r);
 r.status='注文確定';
 r.orders={a:{name:'架空購入者',quantities:{bread:1}}};
 r.planned=structuredClone(r.orders);
 r.shortageConfirmation='none';r.shortageReviewComplete=true;
 s.stocks.push({id:'stock',roundId:r.id,qty:1,productId:'bread'});
 r.stockIds=['stock'];
 s.events.push({id:'planned-snack',roundId:r.id,lines:[{id:'line',productId:'bread',qty:1,used:0}]});
 return {s,r};
}
test('限定訂正の読取判定は注文確定状態・通常編集禁止・入力済み内容を保持',()=>{
 const {s,r}=fixture(),before=structuredClone(s);
 assert.deepEqual(confirmedCorrectionEligibility(s,r.id),{allowed:true,blockers:[]});
 assert.equal(orderReviewAllowed(s,r),false);
 assert.deepEqual(s,before);
 r.planned={a:{quantities:{bread:1},name:'架空購入者'}};
 assert.equal(confirmedCorrectionEligibility(s,r.id).allowed,true);
});
test('限定訂正の入口は納品・数量差分・欠品・送付・受取等の段階に拡張しない',()=>{
 const cases=[
  (s,r)=>r.status='入力中',
  (s,r)=>r.status='納品済み',
  (s,r)=>r.invoice=1,
  (s,r)=>r.planned.a.quantities.bread=2,
  (s,r)=>r.shortageConfirmation='yes',
  (s,r)=>r.shortageReviewComplete=false,
  (s,r)=>r.orders.a.deliveredQuantities={bread:1},
  (s,r)=>s.stocks[0].receivedQty=1,
  (s,r)=>s.stocks.push({sourceStockId:'stock',roundId:'later'}),
  (s,r)=>s.events[0].lines[0].used=1,
  (s,r)=>s.orderTransfers=[{sourceRoundId:r.id}],
  (s,r)=>s.supplierDispatches.push({roundId:r.id,status:'sent'}),
  (s,r)=>s.sales.push({stockId:'stock',void:true}),
  (s,r)=>s.bundleSales=[{components:[{stockId:'stock'}],void:true}],
  (s,r)=>s.otherSales=[{chargeRoundId:r.id}],
  (s,r)=>s.otherSales=[{date:r.date,test:r.test}],
  (s,r)=>s.salesPasteBatches=[{roundId:r.id}],
  (s,r)=>s.externalAllocationBatches=[{roundId:r.id}],
  (s,r)=>r.collectionClose={id:'closed'},
  (s,r)=>s.billingReviews=[{roundId:r.id}],
  (s,r)=>s.collectionCases=[{roundId:r.id,status:'pending'}],
  (s,r)=>s.collectionEntries.push({itemId:'round:'+r.id+':a',roundId:'later'}),
  (s,r)=>s.collectionAllocations=[{parts:[{itemId:'round:'+r.id+':a'}]}],
  (s,r)=>s.collectionCredits=[{appliedTo:'round:'+r.id+':a'}],
  (s,r)=>s.receivableItems.push({roundId:r.id}),
  (s,r)=>s.supplierPlans.push({roundId:r.id}),
  (s,r)=>s.supplierPayments.push({roundId:r.id}),
  (s,r)=>s.externalCashReceipts.push({roundId:r.id}),
 ];
 for(const change of cases){
  const {s,r}=fixture();change(s,r);const before=structuredClone(s);
  assert.equal(confirmedCorrectionEligibility(s,r.id).allowed,false,change.toString());
  assert.deepEqual(s,before);
 }
});
test('無関係の過去回の実績・請求・送付・現金は限定訂正の可否と混同しない',()=>{
 const {s,r}=fixture();
 s.supplierDispatches.push({roundId:'past'});
 s.collectionEntries.push({roundId:'past',itemId:'round:past:a'});
 s.externalCashReceipts.push({roundId:'past'});
 assert.equal(confirmedCorrectionEligibility(s,r.id).allowed,true);
 assert.equal(confirmedCorrectionEligibility(s,'missing').allowed,false);
});

function priceFixture(){
 const s=initialState();
 s.products.push(
  {id:'old',name:'架空パン(涼) 1個',mode:'auto',gross:189,cost:145,category:'パン',active:true},
  {id:'new',name:'架空パン 1個',mode:'auto',gross:219,cost:173,category:'パン',active:true});
 s.productImportHistory=[{id:'fictional-sheet',month:'2026-11',products:[{name:'架空パン 1個',gross:219,price:210}]}];
 const r=newRound(s,'2026-11-27');s.rounds.push(r);
 r.orders={hori:{name:'架空A',quantities:{old:1}},asano:{name:'架空B',quantities:{new:2}}};
 r.planned=structuredClone(r.orders);r.status='注文確定';r.shortageConfirmation='none';r.shortageReviewComplete=true;
 return {s,r,opts:{oldId:'old',primaryId:'new',name:'架空パン',evidence:'架空の同一性確認',priceCorrection:{expectedOldPrice:180,expectedPrice:210,expectedQuantity:1}}};
}
test('注文確定後の同一性と単価は別々にプレビューし、確定数量・元ID・原価・全データを維持する',()=>{
 const {s,r,opts}=priceFixture(),before=structuredClone(s);
 const grouped=previewConfirmedGroupCorrection(s,r.id,{...opts,priceCorrection:null});
 assert.equal(grouped.before.length,2);assert.equal(grouped.after.length,1);
 assert.equal(grouped.quantities.qty,3);assert.equal(grouped.price,null);
 assert.equal(grouped.buyers[0].afterPrice,180);
 const p=previewConfirmedGroupCorrection(s,r.id,opts);
 assert.equal(p.price.delta,30);
 assert.deepEqual(p.buyers.map(x=>[x.buyerId,x.quantity,x.beforePrice,x.afterPrice,x.cost]),[['hori',1,180,210,145],['asano',2,210,210,173]]);
 assert.deepEqual(s,before);assert.equal(orderReviewAllowed(s,r),false);
});
test('異規格・旧数量変化・個別価格・納品後・根拠なしはプレビューも停止する',()=>{
 for(const change of [
  (s,r,o)=>{r.products.find(p=>p.id==='old').name='架空パン 2個';},
  (s,r,o)=>{o.priceCorrection.expectedQuantity=2;},
  (s,r,o)=>{r.products.find(p=>p.id==='old').priceSource='manual';},
  (s,r,o)=>{r.status='納品済み';},
  (s,r,o)=>{o.evidence='';},
  (s,r,o)=>{r.procurementGroups=[{name:'既存',primaryId:'old',memberIds:['old','new'],evidence:'確認'}];},
 ]){
  const {s,r,opts}=priceFixture();change(s,r,opts);const before=structuredClone(s);
  assert.throws(()=>previewConfirmedGroupCorrection(s,r.id,opts));assert.deepEqual(s,before);
 }
});
test('旧スナップショットに原表記がない場合も、同ID・同名称・同区分の保存済み原表記で販売単位を確認する',()=>{
 const {s,r,opts}=priceFixture();
 const old=r.products.find(p=>p.id==='old'),master=s.products.find(p=>p.id==='old');
 old.name='架空パン(涼)';master.name=old.name;master.sourceName='架空パン(涼) 1個';
 assert.equal(previewConfirmedGroupCorrection(s,r.id,opts).price.delta,30);
 master.name='別の名称';
 assert.throws(()=>previewConfirmedGroupCorrection(s,r.id,opts),/販売単位/);
});

test('確定後の限定訂正を確認済みプレビューと理由で保存し、今の価格・元ID・確定進捗・原価を保全する',()=>{
 const {s,r,opts}=priceFixture();
 const before=structuredClone(s),expectedPreview=previewConfirmedGroupCorrection(s,r.id,opts);
 const approval={expectedPreview,reason:'架空の当月価格・同一性確認',requestId:'candidate-one'};
 const record=applyConfirmedGroupCorrection(s,r.id,opts,approval);
 const after=s.rounds[0];
 assert.equal(after.status,'注文確定');assert.deepEqual(after.orders,r.orders);assert.deepEqual(after.planned,r.planned);
 assert.equal(after.shortageConfirmation,'none');
 assert.equal(roundRevenue(after)-roundRevenue(r),30);
 assert.equal(after.products.find(p=>p.id==='old').cost,145);
 assert.equal(after.products.find(p=>p.id==='new').price,210);
 assert.equal(after.confirmedCorrections[0].id,record.id);
 assert.equal(after.priceCorrections[0].before,180);assert.equal(after.priceCorrections[0].after,210);
 assert.deepEqual(after.procurementGroups[0].memberIds,['old','new']);
 for(const k of Object.keys(s).filter(k=>k!=='rounds'))assert.deepEqual(s[k],before[k],k);
 const reloaded=JSON.parse(JSON.stringify(s));validate(reloaded);
 assert.throws(()=>applyConfirmedGroupCorrection(reloaded,r.id,opts,approval),/保存済み/);
 assert.deepEqual(reloaded,s);assert.equal(orderReviewAllowed(s,after),false);
});
test('訂正確定の前に購入者別数量や購入者名、原価・状態が変化すれば、確認をやり直すまで保存しない',()=>{
 for(const change of [
  (s,r)=>{r.orders.hori.name='別の人';r.planned=structuredClone(r.orders);},
  (s,r)=>{r.products.find(p=>p.id==='old').cost=146;},
  (s,r)=>{r.status='納品済み';},
 ]){
  const {s,r,opts}=priceFixture(),expectedPreview=previewConfirmedGroupCorrection(s,r.id,opts);
  change(s,r);const before=structuredClone(s);
  assert.throws(()=>applyConfirmedGroupCorrection(s,r.id,opts,{expectedPreview,reason:'確認済み',requestId:'candidate-two'}));
  assert.deepEqual(s,before);
 }
});
test('価格を訂正しない同一性集約は単価・原価・請求予定を変更せず履歴だけを追加する',()=>{
 const {s,r,opts}=priceFixture();opts.priceCorrection=null;
 const p=previewConfirmedGroupCorrection(s,r.id,opts);
 applyConfirmedGroupCorrection(s,r.id,opts,{expectedPreview:p,reason:'同一商品確認のみ',requestId:'group-only'});
 const after=s.rounds[0];
 assert.equal(after.confirmedCorrections.length,1);
 assert.deepEqual(after.products,r.products);assert.equal(roundRevenue(after),roundRevenue(r));assert.equal(after.priceCorrections,undefined);
 const next=previewConfirmedGroupCorrection(s,r.id,opts),before=structuredClone(s);
 assert.throws(()=>applyConfirmedGroupCorrection(s,r.id,opts,{expectedPreview:next,reason:'再実行',requestId:'repeat'}),/変更する内容がありません/);
 assert.deepEqual(s,before);
});
test('隔離Postgresで確定訂正候補を通常のrevision付き保存・再読込・履歴・競合拒否まで検証する',async()=>{
 const {PGlite}=await import('@electric-sql/pglite'),fs=await import('node:fs/promises');
 const db=new PGlite();
 try{
  await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
  const folder=new URL('../supabase/migrations/',import.meta.url);
  for(const f of (await fs.readdir(folder)).filter(f=>f.endsWith('.sql')).sort())await db.exec(await fs.readFile(new URL(f,folder),'utf8'));
  await db.exec(await fs.readFile(new URL('../supabase/drafts/confirmed-correction-transition.sql',import.meta.url),'utf8'));
  const id='00000000-0000-0000-0000-000000000001';
  await db.exec(`insert into auth.users values('${id}','fixture@example.test');insert into wappan_private.wappan_staff(user_id) values('${id}');set role authenticated;set "request.jwt.claim.sub"='${id}';`);
  const {s,r,opts}=priceFixture(),before=structuredClone(s);
  assert.equal((await db.query("select public.wappan_save(0,$1,'fixture') rev",[before])).rows[0].rev,1);
  const expectedPreview=previewConfirmedGroupCorrection(s,r.id,opts);
  applyConfirmedGroupCorrection(s,r.id,opts,{expectedPreview,reason:'確認済み架空訂正',requestId:'isolated-save'});
  for(const tamper of [
   p=>p.rounds[0].orders.hori.quantities.old=2,
   p=>p.rounds[0].products.find(x=>x.id==='old').cost=999,
   p=>p.rounds[0].products.find(x=>x.id==='new').price=999,
   p=>p.rounds[0].confirmedCorrections[0].preview.pricePlan.delta=999,
   p=>p.rounds[0].confirmedCorrections[0].preview.buyers[0].quantity=99,
   p=>p.rounds[0].confirmedCorrections[0].preview.quantities.sales=99,
   p=>p.rounds[0].confirmedCorrections[0].preview.before[0].qty=99,
   p=>p.rounds[0].confirmedCorrections[0].preview.after[0].qty=99,
   p=>{delete p.rounds[0].confirmedCorrections;}, 

   p=>p.rounds[0].procurementGroups[0].evidence='別の根拠',
   p=>p.buyers[0].active=false,
  ]){
   const corrupted=structuredClone(s);tamper(corrupted);
   await assert.rejects(()=>db.query("select public.wappan_save(1,$1,'invalid correction')",[corrupted]),/Confirmed correction|Invalid/);
   const current=(await db.query("select data,revision from public.wappan_workspace")).rows[0];
   assert.deepEqual(current,{data:before,revision:1});
  }
  assert.equal((await db.query("select public.wappan_save(1,$1,'isolated correction') rev",[s])).rows[0].rev,2);
  const saved=(await db.query("select data,revision from public.wappan_workspace")).rows[0];
  assert.deepEqual(saved.data,s);assert.equal(saved.revision,2);
  const history=(await db.query("select data from public.wappan_revisions order by revision")).rows;
  assert.deepEqual(history.map(x=>x.data),[before,s]);
  await assert.rejects(()=>db.query("select public.wappan_save(1,$1,'stale correction')",[s]),/CONFLICT/);
  assert.deepEqual((await db.query("select data,revision from public.wappan_workspace")).rows[0],saved);
  for(const tamper of [
   p=>delete p.rounds[0].confirmedCorrections,
   p=>p.rounds[0].confirmedCorrections[0].reason='改変',
   p=>p.rounds[0].priceCorrections[0].reason='改変',
   p=>p.rounds[0].procurementGroups[0].name='改変',

   p=>p.rounds.splice(0,1),
  ]){
   const corrupted=structuredClone(s);tamper(corrupted);
   await assert.rejects(()=>db.query("select public.wappan_save(2,$1,'history tamper')",[corrupted]),/Confirmed correction|Invalid/);
   assert.deepEqual((await db.query("select data,revision from public.wappan_workspace")).rows[0],saved);
  }
  // Normal later saves remain possible without editing the immutable audit.
  const later=structuredClone(s);later.rounds[0].note='後日の確認';
  assert.equal((await db.query("select public.wappan_save(2,$1,'normal save') rev",[later])).rows[0].rev,3);
  assert.deepEqual((await db.query("select data from public.wappan_workspace")).rows[0].data,later);
 }finally{await db.close();}
});

test('保存サービス：応答喪失後は同じ訂正IDと確認内容で照合、古いrevisionと別内容再送は拒否',async()=>{
 const {saveConfirmedCorrection}=await import('../src/confirmed-correction-save.js');
 const {s,r,opts}=priceFixture(),before=structuredClone(s);
 const intent={roundId:r.id,options:opts,expectedPreview:previewConfirmedGroupCorrection(s,r.id,opts),expectedRevision:4,reason:'架空訂正',requestId:'isolated-service'};
 let stored=structuredClone(s),rev=4,writes=0,readDown=false;
 const read=async()=>{if(readDown)throw Error('通信断');return {state:structuredClone(stored),revision:rev};};
 const write=async(expected,body)=>{assert.equal(expected,rev);stored=structuredClone(body);rev++;writes++;readDown=true;throw Error('応答喪失');};
 await assert.rejects(saveConfirmedCorrection({read,write},intent),e=>e.uncertain===true);
 assert.equal(writes,1);assert.equal(rev,5);
 readDown=false;
 const recovered=await saveConfirmedCorrection({read,write},intent);
 assert.equal(recovered.entry.id,intent.requestId);assert.equal(recovered.revision,5);assert.equal(writes,1);
 assert.deepEqual(recovered.state.rounds[0].orders,before.rounds[0].orders);
 await assert.rejects(saveConfirmedCorrection({read,write},{...intent,reason:'別内容'}),/同じ訂正ID/);
 await assert.rejects(saveConfirmedCorrection({read,write},{...intent,requestId:'different'}),e=>e.conflict===true);
 assert.equal(writes,1);assert.equal(stored.rounds[0].confirmedCorrections.length,1);
});
