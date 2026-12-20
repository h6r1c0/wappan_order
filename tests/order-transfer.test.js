import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,orderAmount,productTotals,collections,collectionPosition,roundCost,report,stockRemaining,addSale,validate} from '../src/domain.js';
import {upgrade,deliveryTotals,salesOrderQuantities,transferOrderToSales,correctOrderToSalesTransfer} from '../src/commerce.js';
import {receiveCollection} from '../src/collection-workflow.js';

const setup=()=>{
  const s=initialState(),from=newRound(s,'2026-05-07'),to=newRound(s,'2026-05-21');
  s.rounds.push(from,to);from.status='納品済み';from.shortageConfirmation='none';
  const p=from.products.find(x=>x.id==='galette');Object.assign(p,{price:420,cost:120});
  from.orders.hori={name:'架空購入者',quantities:{galette:1}};from.invoice=200;
  upgrade(s);return {s,from,to,p};
};

test('元注文・仕入数を残し別回の販売用持込在庫へ一度だけ移し、原価は一度計上する',()=>{
  const {s,from,to}=setup();
  const before=productTotals(from).find(p=>p.id==='galette').qty;
  const record=transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'本人に渡さず販売用へ'});
  const lot=s.stocks.find(x=>x.id===record.stockId);
  assert.equal(productTotals(from).find(p=>p.id==='galette').qty,before);
  assert.equal(orderAmount(from,from.orders.hori),0);
  assert.equal(collections(s,'','',from.id).find(x=>x.id==='hori'),undefined);
  assert.equal(salesOrderQuantities(s,to.id).galette,undefined);
  assert.equal(deliveryTotals(s,to).some(x=>x.id==='galette'),false);
  assert.equal(stockRemaining(s,lot),1);
  assert.equal(roundCost(s,from),80);
  addSale(s,lot,{date:to.date,qty:1,paid:true});
  assert.equal(stockRemaining(s,lot),0);
  assert.throws(()=>correctOrderToSalesTransfer(s,record.id,0,'取消'),/販売・再振替済み/);
  const rows=report(s,'2026-04-01','2027-03-31',2026);
  assert.equal(rows.revenue,420);assert.equal(rows.cost,200);assert.equal(rows.profit,220);
  validate(s);
});

test('未販売なら履歴を残して取消し、元の請求対象へ戻す',()=>{
  const {s,from,to}=setup();
  const record=transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'販売用へ'});
  correctOrderToSalesTransfer(s,record.id,0,'受取可能になったため');
  assert.equal(record.history.length,1);assert.equal(orderAmount(from,from.orders.hori),420);
  assert.equal(s.stocks.find(x=>x.id===record.stockId).cancelled,true);
  assert.equal(roundCost(s,from),200);validate(s);
});

test('振替先で実購入者に販売し、その回の請求・受取へ一度だけつながる',()=>{
  const {s,from,to}=setup();
  const moved=transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'受取できず販売へ'});
  const stock=s.stocks.find(x=>x.id===moved.stockId);
  addSale(s,stock,{date:to.date,qty:1,destinationType:'buyer',paymentStatus:'later',buyerId:'asano',chargeRoundId:to.id});
  assert.equal(collections(s,'','',from.id).find(x=>x.id==='hori'),undefined);
  assert.equal(collections(s,'','',to.id).find(x=>x.id==='asano').total,420);
  const receipt=receiveCollection(s,{roundId:to.id,buyerId:'asano',received:420});
  const restored=JSON.parse(JSON.stringify(s));
  assert.equal(restored.collectionEntries.filter(x=>x.id===receipt.id).length,1);
  assert.equal(collectionPosition(restored,to.id,'asano').received,420);
  assert.equal(collectionPosition(restored,to.id,'asano').balance,0);
  assert.equal(restored.rounds.find(x=>x.id===from.id).orders.hori.quantities.galette,1);
  assert.equal(restored.rounds.find(x=>x.id===to.id).stockIds.includes(stock.id),false);
  validate(restored);
});

test('請求済み、重複販売、元の注文以上の振替を拒否する',()=>{
  const {s,from,to}=setup();
  assert.throws(()=>transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:2,reason:'販売へ'}),/未振替数/);
  s.billingReviews=[{roundId:from.id,buyerId:'hori'}];
  assert.throws(()=>transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'販売へ'}),/請求・現金/);
});

test('発注済みでも元商品の納品確認前は販売用在庫を作らない',()=>{
  const {s,from,to}=setup();from.status='注文確定';from.shortageConfirmation=null;
  assert.throws(()=>transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'販売へ'}),/入荷済み/);
  assert.equal(s.orderTransfers.length,0);
});

test('後の回で元請求に現金・預かりを充当済みなら、元回に直接受取がなくても振替しない',()=>{
  for(const key of ['collectionAllocations','collectionCredits','collectionReconciliations']){
    const {s,from,to}=setup();
    const claimId=`round:${from.id}:hori`;
    s[key]=key==='collectionAllocations'?[{buyerId:'hori',parts:[{itemId:claimId,amount:420}]}]:
      key==='collectionCredits'?[{buyerId:'hori',appliedTo:claimId,amount:420}]:
      [{buyerId:'hori',roundId:from.id,amount:420}];
    assert.throws(()=>transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'販売へ'}),/請求・現金/);
    assert.equal(s.orderTransfers.length,0);
  }
});

test('同じ注文回への振替も追加発注と区別し、原価未確認なら利益を確定しない',()=>{
  const {s,from}=setup();
  from.products.find(p=>p.id==='galette').cost=null;
  const record=transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:from.id,buyerId:'hori',productId:'galette',qty:1,reason:'園内販売へ'});
  assert.equal(salesOrderQuantities(s,from.id).galette,undefined);
  assert.equal(deliveryTotals(s,from).find(x=>x.id==='galette').personal,1);
  assert.equal(roundCost(s,from),null);
  assert.equal(s.stocks.find(x=>x.id===record.stockId).cost,null);
  validate(s);
});

test('元の納品書で確認した仕入単価を振替時に一度入力し、元商品と持込在庫へつなぐ',()=>{
  const {s,from,to}=setup();from.products.find(p=>p.id==='galette').cost=null;
  const record=transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'販売へ',confirmedCost:120});
  assert.equal(from.products.find(p=>p.id==='galette').cost,120);
  assert.equal(s.stocks.find(x=>x.id===record.stockId).cost,120);
  assert.equal(roundCost(s,from),80);validate(s);
});
