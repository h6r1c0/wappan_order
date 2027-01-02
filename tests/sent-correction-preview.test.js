import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound} from '../src/domain.js';
import {previewSentPersonalCorrection} from '../src/sent-correction-preview.js';
import {planDispatch,recordDispatch,acceptDispatchCorrection} from '../src/supplier-order.js';
function fixture(){
 const s=initialState(),r=newRound(s,'2027-01-29');s.rounds.push(r);
 s.products.push({id:'sample',name:'架空パン 1個',category:'パン',mode:'manual',manual:200,active:true});
 r.products.push({id:'sample',name:'架空パン 1個',category:'パン',price:200,cost:150},{id:'cookie',name:'架空クッキー 1個',category:'焼き菓子',price:250,cost:170});
 r.orders={a:{name:'購入者A',quantities:{sample:2}},b:{name:'購入者B',quantities:{sample:1}}};
 r.planned=structuredClone(r.orders);r.status='注文確定';r.shortageConfirmation='none';r.shortageReviewComplete=true;
 s.supplierDispatches.push({id:'sent',roundId:r.id,status:'sent',pdf:'架空PDF',lines:[{productId:'sample',qty:3,slicedQty:0}]});
 const template={kind:'bread',month:'2027-01',pdf:'架空PDF',rows:[{id:'p',name:'架空パン 1個',y:100}]};
 return {s,r,template};
}
test('送付後の増減・0への訂正は元注文、確定、原価、送付原本を変えず購入者別と発注差分を表示',()=>{
 const {s,r}=fixture(),before=structuredClone(s);
 for(const q of [0,1,3]){
  const x=previewSentPersonalCorrection(s,r.id,{buyerId:'a',productId:'sample',expectedQuantity:2,quantity:q});
  assert.equal(x.totalBefore,3);assert.equal(x.totalRequested,q+1);assert.equal(x.sentQuantity,3);
  assert.equal(x.additionalOrReduction,q-2);assert.equal(x.plannedClaimDelta,(q-2)*200);
  assert.match(x.action,q<2?/減数・取消/:/追加発注/);
 }
 assert.deepEqual(s,before);
});
test('送付後の訂正と未回答減数の競合では増数も再発注せず、他商品を保護する',()=>{
 const {s,r,template}=fixture();
 recordDispatch(s,{id:'reduction',roundId:r.id,pdf:'減数架空原本',lines:[{productId:'sample',qty:-1,slicedQty:0}],issues:[]});
 const p=previewSentPersonalCorrection(s,r.id,{buyerId:'a',productId:'sample',expectedQuantity:2,quantity:3});
 assert.deepEqual(p.pendingReductionIds,['reduction']);assert.equal(p.action,'仕入先の減数回答を確認');
 // Separate synthetic draft branch: requested qty already increased.
 r.orders.a.quantities.sample=3;
 const plan=planDispatch(s,r,template,['sample']);
 assert.match(plan.issues.join(''),/回答を記録/);assert.equal(plan.placements.length,0);
 const before=structuredClone(s);
 assert.throws(()=>recordDispatch(s,{id:'duplicate',roundId:r.id,pdf:'架空',lines:[{productId:'sample',qty:1}],issues:[]}),/回答を記録/);
 assert.deepEqual(s,before);
 r.orders.b.quantities.cookie=1;
 const sweets=planDispatch(s,r,{...template,kind:'sweets',rows:[{id:'c',name:r.products.find(p=>p.id==='cookie').name,y:100}]},['cookie']);
 assert.deepEqual(sweets.issues,[]);assert.equal(sweets.placements.length,1);
 recordDispatch(s,{id:'other',roundId:r.id,pdf:'別区分架空原本',lines:[{productId:'cookie',qty:1,slicedQty:0}],issues:[]});
 acceptDispatchCorrection(s,'reduction');
 const after=planDispatch(s,r,template,['sample']);
 assert.equal(after.lines[0].qty,2);assert.equal(after.lines[0].ordered,2);assert.equal(after.issues.length,0);
 assert.equal(s.supplierDispatches[0].pdf,'架空PDF');assert.equal(s.supplierDispatches[1].pdf,'減数架空原本');
});
test('納品・集金・古い数量・未確認の切り方では送付後プレビューを拒否',()=>{
 for(const alter of [
  (s,r)=>r.status='納品済み',(s,r)=>r.invoice=300,
  (s,r)=>s.collectionEntries.push({roundId:r.id}),
  (s,r)=>{r.orders.a.quantities.sample=1;r.planned=structuredClone(r.orders);},
  (s,r)=>delete s.supplierDispatches[0].lines[0].slicedQty,
 ]){
  const {s,r}=fixture();alter(s,r);const before=structuredClone(s);
  assert.throws(()=>previewSentPersonalCorrection(s,r.id,{buyerId:'a',productId:'sample',expectedQuantity:2,quantity:0}));
  assert.deepEqual(s,before);
 }
});
