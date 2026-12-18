import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,snapshot,orderAmount,productTotals,roundRevenue,collections,validate} from '../src/domain.js';
import {priceReconciliation,applyPriceReconciliation} from '../src/product-reconcile.js';

const setup=()=>{
  const s=initialState();
  const old=s.products.find(p=>p.id==='galette');
  s.buyers.find(b=>b.id==='hori').fixed=[{productId:'galette',qty:2}];
  s.buyers.find(b=>b.id==='asano').fixed=[];
  Object.assign(old,{name:'架空菓子',gross:403,mode:'auto',manual:null,lifecycle:'staple',category:'焼き菓子'});
  const round=newRound(s,'2026-11-27',false,true);s.rounds.push(round);
  s.buyers.push({id:'other',name:'架空購入者',active:true,fixed:[]});
  round.orders.other={name:'架空購入者',quantities:{galette:1}};
  const imported={...old,id:'imported-galette',name:'架空菓子約20g×4個',sourceName:'架空菓子約20g×4個',gross:587,priceSource:'sheet'};
  s.products.push(imported);round.products.push(snapshot(imported));
  s.productImportHistory=[{id:'sample',month:'2026-11',format:'sweets',at:'2026-12-18T00:00:00Z',products:[{name:imported.name,gross:587,category:'焼き菓子'}]}];
  return {s,round,old,imported};
};

test('取込前の固定・通常注文を同じ商品IDのまま一括更新し、新規注文も同額になる',()=>{
  const {s,round,old,imported}=setup();
  const before=structuredClone(s);
  const pairs=priceReconciliation(s,round.id);
  assert.deepEqual(pairs.map(p=>[p.format,p.oldId,p.newId,p.oldPrice,p.newPrice]),[['sweets','galette','imported-galette',400,580]]);
  assert.deepEqual(s,before); // preview is read only
  assert.equal(applyPriceReconciliation(s,round.id,pairs),1);
  assert.equal(round.orders.hori.quantities.galette,2);
  assert.equal(round.orders.other.quantities.galette,1);
  assert.equal(round.products.find(p=>p.id==='galette').price,580);
  assert.equal(round.products.some(p=>p.id===imported.id),false);
  assert.equal(old.gross,587);
  assert.equal(imported.retiredDuplicate,true);
  assert.deepEqual(s.productImportHistory[0].reconciliations[0].pairs,[{oldId:'galette',newId:'imported-galette',oldPrice:400,newPrice:580}]);
  assert.equal(orderAmount(round,round.orders.hori),1160);
  assert.equal(orderAmount(round,round.orders.other),580);
  assert.equal(productTotals(round).find(p=>p.id==='galette').qty,3);
  assert.equal(roundRevenue(round),1740);
  assert.equal(collections(s,'','',round.id).find(row=>row.id==='hori').total,1160);
  const reloaded=JSON.parse(JSON.stringify(s));
  assert.equal(reloaded.rounds[0].products.find(p=>p.id==='galette').price,580);
  assert.deepEqual(priceReconciliation(reloaded,round.id),[]);
  validate(s);
});

test('包装単位の異なる商品、意図的な個別価格、確定請求と現金は自動改定しない',()=>{
  const {s,round}=setup();
  const donut=s.products.find(p=>p.id==='donut');
  Object.assign(donut,{name:'架空パン 2個',manual:170,mode:'manual',category:'パン'});
  round.products.push(snapshot(donut));
  const newDonut={...donut,id:'new-donut',name:'架空パン2本',sourceName:'架空パン2本',gross:283,mode:'auto',manual:null};
  s.products.push(newDonut);round.products.push(snapshot(newDonut));
  s.productImportHistory.push({id:'bread',month:'2026-11',format:'bread',at:'2026-12-18T00:01:00Z',products:[{name:newDonut.name,gross:283,category:'パン'}]});
  assert.deepEqual(priceReconciliation(s,round.id,'bread'),[]);
  const pairs=priceReconciliation(s,round.id);
  round.invoice={amount:10};
  assert.deepEqual(priceReconciliation(s,round.id),[]);
  assert.throws(()=>applyPriceReconciliation(s,round.id,pairs),/状態が変わりました/);
  round.invoice=null;
  s.collectionEntries=[{roundId:round.id,received:100}];
  assert.deepEqual(priceReconciliation(s,round.id),[]);
  assert.equal(round.products.find(p=>p.id==='galette').price,400);
});

test('取込後の新商品に注文があれば旧IDへ統合しない',()=>{
  const {s,round}=setup();
  round.orders.other.quantities['imported-galette']=1;
  assert.deepEqual(priceReconciliation(s,round.id),[]);
});
