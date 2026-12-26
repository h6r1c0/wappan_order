import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,validate,roundRevenue,roundCost,collections} from '../src/domain.js';
import {upgrade,deliveryTotals,setSalesOrderQuantities,setSnackOrderQuantities} from '../src/commerce.js';
import {changeReviewQuantity} from '../src/order-review.js';
import {linkProcurementGroup} from '../src/procurement-groups.js';
import {shortageRecipients,applyShortage,fairAllocation} from '../src/shortages.js';
import {parseBatchOrder,applyBatchOrder,batchProductQuery,reclassifyBuyerHeading} from '../src/batch-import.js';
import {buyerCandidates} from '../src/line-import.js';
function fixture(){
 const s=upgrade(initialState());
 s.buyers=[{id:'a',name:'架空姓悠人',kana:'かくうせいゆうと',active:true,fixed:[]},{id:'b',name:'別の人',active:true,fixed:[]}];
 s.products=s.products.filter(p=>p.id!=='milk');
 for(const [id,name,manual,cost] of [['m','ミルクスティック4本',290,238],['h','天然酵母ハイジの白パン3個',370,298],['ch','リーン天然酵母ちびハイジの白パン6個',380,300],['a-old','りんごデニッシュ(涼)',190,150],['a-new','りんごデニッシュ1個',240,170],['roll','架空ロール4個',180,140]])s.products.push({id,name,manual,cost,category:'パン',active:true,mode:'manual',start:'',end:''});
 const r=newRound(s,'2026-11-27');s.rounds.push(r);return {s,r};
}
test('発注確認で個人・販売・おやつの訂正を区別し、3→2・0までの変更・古い現在値・確定後拒否',()=>{
 const {s,r}=fixture();r.orders.a={name:s.buyers[0].name,quantities:{m:1}};r.orders.b={name:s.buyers[1].name,quantities:{m:1,h:1}};
 setSalesOrderQuantities(s,r.id,{m:1});
 const change=(kind,buyerId,previous,quantity)=>changeReviewQuantity(s,r.id,{kind,buyerId,productId:'m',previous,quantity});
 assert.equal(deliveryTotals(s,r).find(p=>p.id==='m').qty,3);
 change('personal','b',1,0);assert.equal(deliveryTotals(s,r).find(p=>p.id==='m').qty,2);assert.equal(r.orders.b.quantities.h,1);
 change('sales','',1,2);change('snack','',0,1);
 assert.deepEqual(deliveryTotals(s,r).find(p=>p.id==='m'),{id:'m',name:'ミルクスティック4本',personal:1,sales:2,snack:1,onsite:2,event:1,external:0,qty:4});
 assert.throws(()=>change('sales','',1,0),/変わりました/);
 change('sales','',2,1);change('snack','',1,0);assert.equal(deliveryTotals(s,r).find(p=>p.id==='m').qty,2);
 validate(JSON.parse(JSON.stringify(s)));r.status='注文確定';assert.throws(()=>change('personal','a',1,0),/確定済み/);
});
test('同一発注商品は1+2=3、購入者・単価・原価・請求保持、欠品配分は元IDへ',()=>{
 const {s,r}=fixture();r.orders.a={name:s.buyers[0].name,quantities:{'a-old':1}};r.orders.b={name:s.buyers[1].name,quantities:{'a-new':2}};
 const before=structuredClone({orders:r.orders,products:r.products,collections:collections(s,'','',r.id),revenue:roundRevenue(r),cost:roundCost(s,r)});
 linkProcurementGroup(s,r.id,{name:'りんごデニッシュ',primaryId:'a-new',memberIds:['a-old','a-new'],evidence:'架空の同一商品確認'});
 assert.equal(deliveryTotals(s,r).filter(p=>p.name.includes('りんごデニッシュ')).length,1);
 assert.equal(deliveryTotals(s,r).find(p=>p.id==='a-new').qty,3);
 assert.deepEqual({orders:r.orders,products:r.products,collections:collections(s,'','',r.id),revenue:roundRevenue(r),cost:roundCost(s,r)},before);
 validate(JSON.parse(JSON.stringify(s)));r.status='注文確定';r.planned=structuredClone(r.orders);
 const rows=shortageRecipients(s,r,'a-new');assert.equal(rows.length,2);
 applyShortage(s,r.id,'a-new',2,Object.fromEntries(rows.map(x=>[x.key,1])),'manual',rows);
 assert.equal(r.orders.a.deliveredQuantities['a-old'],1);assert.equal(r.orders.b.deliveredQuantities['a-new'],1);
 assert.equal(roundRevenue(r),430);assert.equal(deliveryTotals(s,r).find(p=>p.id==='a-new').qty,3);
 validate(s);assert.throws(()=>linkProcurementGroup(s,r.id,{name:'x',primaryId:'a-new',memberIds:['a-new','m'],evidence:'確認'}),/発注確定/);
});
test('同じ購入者が旧新両IDを持つ場合は抽選の二重抽選を拒否',()=>{
 const {s,r}=fixture();r.orders.a={name:s.buyers[0].name,quantities:{'a-old':1,'a-new':2}};
 linkProcurementGroup(s,r.id,{name:'りんごデニッシュ',primaryId:'a-new',memberIds:['a-old','a-new'],evidence:'架空確認'});
 assert.throws(()=>fairAllocation(shortageRecipients(s,r,'a-new'),2),/手動/);
});
test('略称で白パンの3個入りを自動認識し、6個入り・別品・無関係な選択を拒否',()=>{
 const {s,r}=fixture();const rows=parseBatchOrder('架空姓悠人\nハイジ白パン 3個入り 1\nミルクスティック 1\n園内販売\nミルクスティック 1',s,r);
 assert.deepEqual(rows.map(x=>[x.productId,x.qty]),[['h',1],['m',1],['m',1]]);
 const bad={...rows[0],productName:'ミルクスティック4本',productId:'m'};assert.throws(()=>applyBatchOrder(s,r.id,[bad]),/確認/);
 assert.equal(parseBatchOrder('園内販売\nハイジ白パン 6個入り 1',s,r)[0].productId,'');
 assert.equal(batchProductQuery('ハイジ白パン 3個入り 1'),'ハイジ白パン 3個入り');
 applyBatchOrder(s,r.id,rows);assert.equal(deliveryTotals(s,r).find(p=>p.id==='m').qty,2);validate(s);
});
test('氏名別表記は候補を示し、本人確認後の別名保存と再利用は別段階',()=>{
 const {s,r}=fixture();const rows=parseBatchOrder('架空姓（ゆうと）\nハイジ白パン 3個入り 1\nミルクスティック 1\n園内販売\nミルクスティック 1',s,r);
 assert.equal(rows[0].buyerId,'');assert.equal(rows[0].buyerName,'架空姓(ゆうと)');assert.equal(rows[0].groupId,rows[1].groupId);
 assert.equal(buyerCandidates(rows[0].buyerName,s.buyers)[0].id,'a');
 applyBatchOrder(s,r.id,rows.map(x=>x.kind==='personal'?{...x,buyerId:'a',confirmedBuyerAlias:x.buyerName}:x));
 const next=parseBatchOrder('架空姓（ゆうと）\nハイジ白パン 3個入り 1',s,r);
 assert.equal(next[0].buyerId,'a');
 assert.equal(r.orders.a.quantities.h,1);assert.equal(r.orders.a.quantities.m,1);
});
test('旧端末で誤認識した見出しを訂正し後続だけに適用、手動保留と次の見出し維持',()=>{
 const {s,r}=fixture();
 const rows=[{raw:'架空姓(ゆうと)',kind:'personal',qty:0,productId:'',held:true,buyerId:'',buyerName:''},
 {raw:'ハイジ白パン 3個入り 1',productId:'h',productName:'ハイジ白パン 3個入り',kind:'personal',qty:1,held:true},
 {raw:'ミルクスティック 1',productId:'m',productName:'ミルクスティック',kind:'personal',qty:1,held:true,manualHold:true},
 {raw:'ミルクスティック 1',productId:'m',productName:'ミルクスティック',kind:'sales',qty:1,held:false}];
 const result=reclassifyBuyerHeading(rows,0,'a','架空姓悠人');
 assert.equal(result[0].ignored,true);assert.equal(result[1].buyerId,'a');assert.equal(result[1].held,false);assert.equal(result[2].held,true);assert.equal(result[3].kind,'sales');
 assert.equal(applyBatchOrder(s,r.id,result),2);assert.equal(r.pendingImports[0].manualHold,true);
 assert.equal(r.orders.a.quantities.h,1);assert.equal(r.orders.a.quantities.m,undefined);
});
test('発注商品グループのDB保存形式を検証し、存在しないID・重複IDを拒否',async()=>{
 const {PGlite}=await import('@electric-sql/pglite'),fs=await import('node:fs/promises');
 const db=new PGlite();
 try{
  await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;");
  for(const f of (await fs.readdir(new URL('../supabase/migrations/',import.meta.url))).sort())await db.exec(await fs.readFile(new URL('../supabase/migrations/'+f,import.meta.url),'utf8'));
  const {s,r}=fixture();r.orders.a={name:s.buyers[0].name,quantities:{'a-old':1}};r.orders.b={name:s.buyers[1].name,quantities:{'a-new':2}};
  linkProcurementGroup(s,r.id,{name:'りんごデニッシュ',primaryId:'a-new',memberIds:['a-old','a-new'],evidence:'架空確認'});
  await db.query('select public.wappan_validate($1)',[s]);
  const round=JSON.parse(JSON.stringify(s));round.rounds[0].procurementGroups[0].memberIds.push('missing');
  await assert.rejects(()=>db.query('select public.wappan_validate($1)',[round]),/procurement group reference/);
  round.rounds[0].procurementGroups[0].memberIds[2]='a-new';
  await assert.rejects(()=>db.query('select public.wappan_validate($1)',[round]),/Duplicate procurement group member/);
  r.status='注文確定';r.planned=structuredClone(r.orders);const rows=shortageRecipients(s,r,'a-new');
  applyShortage(s,r.id,'a-new',2,Object.fromEntries(rows.map(x=>[x.key,1])),'manual',rows);
  await db.query('select public.wappan_validate($1)',[s]);
 }finally{await db.close();}
});
test('確認した重複だけ将来のマスター候補から除き、旧ID・現在価格・月次再取込を維持',async()=>{
 const {retireConfirmedMasterDuplicate}=await import('../src/master-identity.js');
 const {matchedProduct}=await import('../src/product-match.js');
 const {s,r}=fixture();
 // Supplier source gives explicit equal package size for old entry.
 s.products.find(p=>p.id==='a-old').sourceName='りんごデニッシュ(涼) 1個';
 r.orders.a={name:s.buyers[0].name,quantities:{'a-old':1}};r.orders.b={name:s.buyers[1].name,quantities:{'a-new':2}};
 const saved=structuredClone(r);
 s.buyers[0].fixed=[{productId:'a-old',qty:1}];
 assert.throws(()=>retireConfirmedMasterDuplicate(s,{oldId:'a-old',primaryId:'a-new',evidence:'架空確認'}),/定期注文/);
 s.buyers[0].fixed=[];
 assert.throws(()=>retireConfirmedMasterDuplicate(s,{oldId:'ch',primaryId:'h',evidence:'架空確認'}),/販売単位/);
 retireConfirmedMasterDuplicate(s,{oldId:'a-old',primaryId:'a-new',evidence:'架空確認'});
 assert.deepEqual(r,saved);assert.ok(s.products.some(p=>p.id==='a-old'&&p.retiredDuplicate==='a-new'));
 assert.equal(matchedProduct(s.products,'りんごデニッシュ(涼) 1個').id,'a-new');
 const next=newRound(s,'2026-12-11');assert.equal(next.products.some(p=>p.id==='a-old'),false);
 assert.equal(parseBatchOrder('園内販売\nりんごデニッシュ(涼) 1個 2',s,next)[0].productId,'a-new');
 validate(s);
});
test('保存方法の明示的な相違・重量違いは自動確定せず、別名候補の存在も新規登録を否定しない',()=>{
 const {s,r}=fixture();
 r.products.push({id:'chilled',name:'架空の試験パン(涼) 3個',price:200},{id:'weight',name:'架空の重量パン 約120g 1個',price:200});
 assert.equal(parseBatchOrder('園内販売\n架空の試験パン(冷) 3個入り 1',s,r)[0].productId,'');
 assert.equal(parseBatchOrder('園内販売\n架空の重量パン 約180g 1個入り 1',s,r)[0].productId,'');
});
test('組合せ候補の送信済み発注記録がある回はグループ化と通常数量訂正を止める',()=>{
 const {s,r}=fixture();r.orders.a={name:s.buyers[0].name,quantities:{m:1}};
 s.supplierDispatches=[{id:'fake-dispatch',roundId:r.id,status:'sent',lines:[{productId:'m',qty:1}]}];
 assert.throws(()=>changeReviewQuantity(s,r.id,{kind:'personal',productId:'m',buyerId:'a',previous:1,quantity:0}),/確定済み/);
 assert.throws(()=>linkProcurementGroup(s,r.id,{name:'りんごデニッシュ',primaryId:'a-new',memberIds:['a-old','a-new'],evidence:'架空確認'}),/発注確定/);
});

test('確認済み同一商品の通常候補は一つ、既存の旧注文だけ元ID・価格で編集、貼付の二重注文も拒否',async()=>{
 const {roundProductChoices}=await import('../src/procurement-groups.js');
 const {batchProducts,existingBatchOrder}=await import('../src/batch-import.js');
 const {s,r}=fixture();r.orders.a={name:s.buyers[0].name,quantities:{'a-old':1}};
 r.products.find(p=>p.id==='a-old').sourceName='りんごデニッシュ(涼) 1個';
 linkProcurementGroup(s,r.id,{name:'りんごデニッシュ',primaryId:'a-new',memberIds:['a-old','a-new'],evidence:'架空確認'});
 assert.deepEqual(roundProductChoices(r).filter(p=>p.id.startsWith('a-')).map(p=>p.id),['a-new']);
 assert.deepEqual(roundProductChoices(r,r.products,{'a-old':0},{'a-old':1}).filter(p=>p.id.startsWith('a-')).map(p=>[p.id,p.price]),[['a-old',190]]);
 assert.equal(batchProducts(s,r).filter(p=>p.id.startsWith('a-')).length,1);
 const row=parseBatchOrder('架空姓悠人\nりんごデニッシュ(涼) 1',s,r)[0];
 assert.equal(row.productId,'a-new');assert.equal(existingBatchOrder(s,r,row),true);
 assert.throws(()=>applyBatchOrder(s,r.id,[row]),/登録済み/);
 assert.throws(()=>changeReviewQuantity(s,r.id,{kind:'personal',productId:'a-new',buyerId:'a',previous:0,quantity:1}),/元の注文/);
 assert.equal(r.orders.a.quantities['a-old'],1);
});

test('ソーセージパンとロールは別商品、今回限りの別表記は次回の確定別名にならない',async()=>{
 const {retireConfirmedMasterDuplicate}=await import('../src/master-identity.js');
 const {productChoiceName}=await import('../src/product-names.js');
 const {s,r}=fixture();
 for(const [id,name] of [['roll-s','ソーセージロール(涼) 1個'],['bread-s','ソーセージパン(リニューアル)1個']]){
   s.products.push({id,name,category:'パン',active:true,mode:'manual',manual:200});
   r.products.push({id,name,category:'パン',price:200});
 }
 assert.throws(()=>retireConfirmedMasterDuplicate(s,{oldId:'roll-s',primaryId:'bread-s',evidence:'誤った確認'}),/別商品/);
 assert.throws(()=>linkProcurementGroup(s,r.id,{name:'ソーセージ',memberIds:['roll-s','bread-s'],primaryId:'bread-s',evidence:'誤った確認'}),/別商品/);
 assert.equal(productChoiceName(r.products.find(p=>p.id==='bread-s')),'ソーセージパン 1個');
 assert.notEqual(productChoiceName(r.products.find(p=>p.id==='roll-s')),'ソーセージパン 1個');
 const row=parseBatchOrder('架空姓悠人\nウインナーロール 1',s,r)[0];
 assert.equal(row.productId,'');
 applyBatchOrder(s,r.id,[{...row,productId:'bread-s',confirmedProductAlias:false}]);
 assert.equal(r.orders.a.quantities['bread-s'],1);
 assert.equal(parseBatchOrder('別の人\nウインナーロール 1',s,r)[0].productId,'');
});

test('過去の確認済み旧IDも保持し、旧価格は現在の未確定回でだけ明示訂正する',async()=>{
 const {retireConfirmedMasterDuplicate,applyCurrentSheetGroupPrice}=await import('../src/master-identity.js');
 const {matchedProduct}=await import('../src/product-match.js');
 const {s,r}=fixture();const old=s.products.find(p=>p.id==='a-old'),next=s.products.find(p=>p.id==='a-new');
 old.mode='auto';old.gross=195;old.sourceName='りんごデニッシュ(涼) 1個';next.mode='auto';next.gross=249;
 for(const p of r.products.filter(p=>p.id.startsWith('a-')))p.priceSource='sheet';
 const seed=s.products.find(p=>p.id==='apple');if(seed){seed.active=false;seed.retiredDuplicate='a-old';}
 s.products.push({id:'oldest',name:'りんごデニッシュ',category:'パン',active:false,retiredDuplicate:'a-old'});
 const hist=structuredClone(r);hist.id='past';hist.date='2026-10-30';hist.status='注文確定';s.rounds.push(hist);
 r.orders.a={name:s.buyers[0].name,quantities:{'a-old':1}};r.orders.b={name:s.buyers[1].name,quantities:{'a-new':2}};
 s.productImportHistory=[{month:'2026-11',products:[{name:next.name,gross:249,price:240}]}];
 linkProcurementGroup(s,r.id,{name:'りんごデニッシュ',primaryId:'a-new',memberIds:['a-old','a-new'],evidence:'架空確認'});
 const past=structuredClone(hist),orders=structuredClone(r.orders);
 retireConfirmedMasterDuplicate(s,{oldId:'a-old',primaryId:'a-new',evidence:'架空確認'});
 assert.equal(matchedProduct(s.products,'りんごデニッシュ').id,'a-new');
 assert.equal(s.products.find(p=>p.id==='oldest').retiredDuplicate,'a-new');
 const plan={oldId:'a-old',primaryId:'a-new',expectedOldPrice:190,expectedPrice:240,expectedQuantity:1};
 assert.equal(applyCurrentSheetGroupPrice(s,r.id,plan).delta,50);
 assert.deepEqual(hist,past);assert.deepEqual(r.orders,orders);
 assert.equal(r.products.find(p=>p.id==='a-old').price,240);
 assert.equal(r.products.find(p=>p.id==='a-old').cost,150);
 assert.throws(()=>applyCurrentSheetGroupPrice(s,r.id,plan),/価格/);
});
