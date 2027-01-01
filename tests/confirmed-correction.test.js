import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound} from '../src/domain.js';
import {confirmedCorrectionEligibility,previewConfirmedGroupCorrection} from '../src/confirmed-correction.js';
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
 s.productImportHistory=[{month:'2026-11',products:[{name:'架空パン 1個',gross:219,price:210}]}];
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
