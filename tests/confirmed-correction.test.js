import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound} from '../src/domain.js';
import {confirmedCorrectionEligibility} from '../src/confirmed-correction.js';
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
