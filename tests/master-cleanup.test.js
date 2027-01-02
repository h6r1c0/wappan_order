import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,addSale,updateSaleDestination,collections,report,productAvailable} from '../src/domain.js';
import {marketUsage,removeUnusedMarket} from '../src/commerce.js';
import {productDisplayName,productImportIdentity} from '../src/product-names.js';
import {permanentProduct} from '../src/excel.js';

test('商品名は規格を保ち、仕入先名と注文履歴を変更しない',()=>{
  const names=[['塩パン 1個','塩パン'],['くるみパン 1個入り','くるみパン 1個'],
    ['くるみパン 2個入り','くるみパン 2個'],['ツイストドーナツ 2個入り','ツイストドーナツ 2個'],
    ['ハイジの白パン 3個入り','ハイジの白パン 3個'],['ハイジの白パン 1個入り','ハイジの白パン 1個']];
  for(const [source,label] of names)assert.equal(productDisplayName(source),label);
  assert.notEqual(productImportIdentity(names[1][0]),productImportIdentity(names[2][0]));
  assert.equal(permanentProduct('くるみパン 1個'),true);
  assert.equal(permanentProduct('ツイストドーナツ 2個'),true);
  const state=initialState();const before=structuredClone(state);
  productDisplayName(state.products[3].name);
  assert.deepEqual(state,before);
});

test('重複商品の候補だけを隠し、過去の注文スナップショットは保持する',()=>{
  const state=initialState();const round=newRound(state,'2026-09-11');
  const legacy=state.products.find(p=>p.id==='bread');
  legacy.retiredDuplicate='canonical';legacy.active=false;
  assert.equal(productAvailable(legacy,round.date),false);
  assert.equal(round.products.some(p=>p.id==='bread'),true);
  const next=newRound(state,'2026-10-16');
  assert.equal(next.products.some(p=>p.id==='bread'),false);
  assert.equal(state.products.some(p=>p.id==='bread'),true);
});

test('販売場所の削除は参照と経費を確認し、未使用だけ削除する',()=>{
  const state=initialState();const m={id:'place',roundId:'r',name:'催し',date:'2026-10-16',expense:0,expenseMode:'reference'};
  state.markets.push(m);
  assert.deepEqual(marketUsage(state,m.id),{stock:false,sales:false,sets:false,expense:false,history:false});
  state.bundles.push({id:'set',marketId:m.id});
  assert.throws(()=>removeUnusedMarket(state,m.id),/削除できません/);
  assert.equal(state.markets.length,1);
  state.bundles=[];m.expense=100;
  assert.throws(()=>removeUnusedMarket(state,m.id),/削除できません/);
  m.expense=0;removeUnusedMarket(state,m.id);
  assert.equal(state.markets.length,0);
});

test('名称のない支払い済み販売は一度だけ売上へ入り、個人請求には入らない',()=>{
  const state=initialState();state.buyers.push({id:'buyer',name:'購入者',active:true,fixed:[]});
  const r=newRound(state,'2026-10-16');state.rounds.push(r);
  const stock={id:'stock',roundId:r.id,productId:'milk',name:'ミルクスティックパン',date:r.date,qty:2,price:280,cost:225,test:false};
  state.stocks.push(stock);r.stockIds.push(stock.id);
  addSale(state,stock,{date:r.date,qty:1,price:280,destinationType:'external',paymentStatus:'paid',destinationName:''});
  assert.equal(state.sales[0].paid,true);
  assert.equal(collections(state,'2026-10-16','2026-10-16').some(x=>x.id==='buyer'),false);
  assert.equal(state.sales.length,1);
  const first=report(state,r.date,r.date,2026).rows.find(x=>x.id===state.sales[0].id);
  updateSaleDestination(state,state.sales[0].id,{destinationType:'buyer',buyerId:'buyer',chargeRoundId:r.id,salePlace:'催し',marketId:null});
  assert.equal(state.sales.length,1);
  assert.equal(state.sales[0].salePlace,'催し');
  assert.equal(collections(state,r.date,r.date,r.id).find(x=>x.id==='buyer').onsite,280);
  const after=report(state,r.date,r.date,2026).rows.find(x=>x.id===state.sales[0].id);
  assert.equal(after.revenue,first.revenue);
});

test('確認済み同一商品でも常設定番を期間限定IDへ寄せて翌月の商品を消さない',async()=>{
  const {retireConfirmedMasterDuplicate}=await import('../src/master-identity.js');
  const state=initialState();
  const old={id:'old-form',name:'架空パン',sourceName:'架空パン4本',category:'パン',mode:'manual',manual:280,active:true,lifecycle:'permanent'};
  const next={id:'new-form',name:'架空パン4本',sourceName:'架空パン4本',category:'パン',mode:'auto',gross:297,active:true,lifecycle:'once',importMonth:'2026-11'};
  state.products.push(old,next);
  const round=newRound(state,'2026-11-27');state.rounds.push(round);
  const before=structuredClone(state);
  const options={oldId:old.id,primaryId:next.id,evidence:'包装の同一性のみ確認'};
  assert.throws(()=>retireConfirmedMasterDuplicate(state,options),/取扱期間/);
  assert.deepEqual(state,before);
  next.lifecycle='permanent';next.end='2026-11-30';
  assert.throws(()=>retireConfirmedMasterDuplicate(state,options),/取扱期間/);
  next.end='';
  const historical=structuredClone(round);
  retireConfirmedMasterDuplicate(state,options);
  assert.deepEqual(round,historical);
  assert.equal(newRound(state,'2026-12-18').products.some(p=>p.id===next.id),true);
  assert.equal(newRound(state,'2026-12-18').products.some(p=>p.id===old.id),false);
});

test('期間限定商品同士でも対象月・注文回が異なれば、同一性だけで旧IDを選択対象外にしない',async()=>{
 const {retireConfirmedMasterDuplicate}=await import('../src/master-identity.js');
 const s=initialState(),old={id:'once-old',name:'架空限定パン3個',category:'パン',active:true,lifecycle:'once',importMonth:'2026-11'},next={...old,id:'once-next',name:'架空限定パン3個入り',importMonth:'2026-12'};
 s.products.push(old,next);
 const options={oldId:old.id,primaryId:next.id,evidence:'包装の同一性確認'};
 const before=structuredClone(s);assert.throws(()=>retireConfirmedMasterDuplicate(s,options),/取扱期間/);assert.deepEqual(s,before);
 delete old.importMonth;delete next.importMonth;old.roundId='first';next.roundId='second';
 assert.throws(()=>retireConfirmedMasterDuplicate(s,options),/取扱期間/);
 next.roundId='first';
 retireConfirmedMasterDuplicate(s,options);assert.equal(old.active,false);assert.equal(old.retiredDuplicate,next.id);
});

test('重複整理の連鎖で過去の定番・包装を見失わない',async()=>{
 const {retireConfirmedMasterDuplicate}=await import('../src/master-identity.js');
 const s=initialState();
 const first={id:'chain-first',name:'架空パン 3個',category:'パン',active:true,lifecycle:'permanent'};
 const middle={...first,id:'chain-middle',name:'架空パン 3個入り'};
 const next={...first,id:'chain-next',name:'架空パン(涼) 3個'};
 s.products.push(first,middle,next);
 retireConfirmedMasterDuplicate(s,{primaryId:middle.id,oldId:first.id,evidence:'架空の確認'});
 // Model a later, independently edited active period. Do not propagate it
 // backwards through the earlier confirmed permanent association.
 middle.lifecycle='once';middle.importMonth='2026-11';
 next.lifecycle='once';next.importMonth='2026-11';
 const opt={oldId:middle.id,primaryId:next.id,evidence:'架空の確認'};
 const before=structuredClone(s);
 assert.throws(()=>retireConfirmedMasterDuplicate(s,opt),/取扱期間/);
 assert.deepEqual(s,before);
 next.lifecycle='permanent';delete next.importMonth;
 first.name='架空パン 4個';const mismatch=structuredClone(s);
 assert.throws(()=>retireConfirmedMasterDuplicate(s,opt),/販売単位/);
 assert.deepEqual(s,mismatch);
 first.name='架空パン 3個';
 retireConfirmedMasterDuplicate(s,opt);
 assert.equal(first.retiredDuplicate,next.id);assert.equal(middle.retiredDuplicate,next.id);
 assert.equal(productAvailable(next,'2027-01-15'),true);
});
