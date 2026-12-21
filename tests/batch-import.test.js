import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,validate} from '../src/domain.js';
import {salesOrderQuantities,snackOrderQuantities} from '../src/commerce.js';
import {parseBatchOrder,applyBatchOrder,existingBatchOrder} from '../src/batch-import.js';
import {productCandidates,samePack} from '../src/line-import.js';

function fixture(){const s=initialState(),r=newRound(s,'2026-10-16');s.rounds.push(r);return {s,r};}
test('LINEの複数人と販売用・おやつ用を一回の貼り付けで区分し、確認後にだけ保存',()=>{
 const {s,r}=fixture();
 const rows=parseBatchOrder('ホリ\n黒糖ブレッド 2\n浅野\nミルクスティックパン 1\n販売用\n黒糖ブレッド ×3\nおやつ用\nミルクスティックパン 4',s,r);
 assert.deepEqual(rows.map(x=>[x.kind,x.buyerId,x.productId,x.qty]),[['personal','hori','brown',2],['personal','asano','milk',1],['sales','', 'brown',3],['snack','','milk',4]]);
 assert.equal(Object.keys(r.orders).length,0);
 applyBatchOrder(s,r.id,rows);validate(s);
 assert.equal(r.orders.hori.quantities.brown,2);assert.equal(r.orders.asano.quantities.milk,1);
 assert.equal(r.orders.asano.quantities.brown,1); // 既存の固定注文も保持
 assert.equal(salesOrderQuantities(s,r.id).brown,3);assert.equal(snackOrderQuantities(s,r.id).milk,4);
 assert.throws(()=>applyBatchOrder(s,r.id,rows),/取込済み/);
});
test('曖昧な区分や未登録商品は自動確定せず、既存の注文を上書きしない',()=>{
 const {s,r}=fixture(),ambiguous=parseBatchOrder('謎のパン 3',s,r);
 assert.equal(ambiguous[0].kind,'');assert.equal(ambiguous[0].productId,'');
 assert.throws(()=>applyBatchOrder(s,r.id,ambiguous),/確認/);
 r.orders.hori={name:'堀',quantities:{brown:2}};
 const rows=parseBatchOrder('ホリ\n黒糖ブレッド 3',s,r);
 assert.throws(()=>applyBatchOrder(s,r.id,rows),/登録済み/);
 assert.equal(r.orders.hori.quantities.brown,2);
});
test('未登録の購入者名の後に続く商品を直前の購入者へ誤割当しない',()=>{
 const {s,r}=fixture();
 const rows=parseBatchOrder('ホリ\n黒糖ブレッド 1\n山田花子\nミルクスティックパン 2',s,r);
 assert.equal(rows[0].buyerId,'hori');
 assert.equal(rows.length,2);
 assert.equal(rows[1].productId,'milk');
 assert.equal(rows[1].buyerId,'');
 assert.equal(rows[1].buyerName,'山田花子');
 assert.throws(()=>applyBatchOrder(s,r.id,rows),/確認/);
 assert.equal(Object.keys(r.orders).length,0);
});
test('未登録購入者の複数商品、園内販売、既存購入者、おやつを見出しごとに分けて部分保存',()=>{
 const {s,r}=fixture();
 const text='架空新規\n黒糖ブレッド 2\nミルクスティックパン 1\n園内販売\n黒糖ブレッド 3\nホリ\nミルクスティックパン 2\nおやつ用\n黒糖ブレッド 1';
 const rows=parseBatchOrder(text,s,r);
 assert.deepEqual(rows.map(x=>[x.kind,x.buyerName,x.qty]),[
  ['personal','架空新規',2],['personal','架空新規',1],['sales','',3],['personal','ホリ',2],['snack','',1]]);
 assert.equal(rows.some(x=>x.raw==='園内販売'||x.raw==='架空新規'),false);
 const partial=rows.map(x=>({...x,held:x.buyerName==='架空新規'}));
 assert.equal(applyBatchOrder(s,r.id,partial),3);validate(s);
 assert.equal(r.pendingImports.length,2);assert.deepEqual(r.pendingImports.map(x=>x.buyerName),['架空新規','架空新規']);
 assert.equal(salesOrderQuantities(s,r.id).brown,3);assert.equal(snackOrderQuantities(s,r.id).brown,1);
 const id='new-qa';s.buyers.push({id,name:'架空新規',kana:'かくうしんき',active:true,fixed:[]});
 const rest=r.pendingImports.map(x=>({...x,pendingId:x.id,buyerId:id,productId:rows.find(y=>y.raw===x.raw).productId,held:false}));
 assert.equal(applyBatchOrder(s,r.id,rest),2);validate(s);
 assert.equal(r.pendingImports.length,0);assert.equal(r.orders[id].quantities.brown,2);assert.equal(r.orders[id].quantities.milk,1);
 assert.equal(r.orders.hori.quantities.milk,2);
 assert.throws(()=>applyBatchOrder(s,r.id,rows.map(x=>({...x,buyerId:x.buyerName==='架空新規'?id:x.buyerId}))),/登録済み|取込済み/);
});
test('確認済みの商品表記は貼り付けでも同じ商品IDを選び、異なる販売単位を推測しない',()=>{
 const {s,r}=fixture();
 r.products.push({id:'twist-old',name:'ツイストドーナツ 2個',sourceName:'ツイストドーナツ 2個入り',verifiedImportNames:['ツイストドーナツ 2本'],price:220});
 assert.equal(parseBatchOrder('ホリ\nツイストドーナツ 2本 2',s,r)[0].productId,'twist-old');
 assert.equal(parseBatchOrder('ホリ\nツイストドーナツ 3個 2',s,r)[0].productId,'');
});
test('既存の固定注文と同じ商品は保留候補に分け、他の行だけ保存して二重登録しない',()=>{
 const {s,r}=fixture();
 r.orders.asano={name:'浅野',quantities:{brown:1}};
 const rows=parseBatchOrder('浅野\n黒糖ブレッド 1\n園内販売\nミルクスティックパン 2',s,r);
 assert.equal(existingBatchOrder(s,r,rows[0]),true);
 assert.equal(existingBatchOrder(s,r,rows[1]),false);
 assert.equal(applyBatchOrder(s,r.id,rows.map(x=>({...x,held:existingBatchOrder(s,r,x)}))),1);
 assert.equal(r.orders.asano.quantities.brown,1);
 assert.equal(salesOrderQuantities(s,r.id).milk,2);
 assert.equal(r.pendingImports.length,1);
 validate(s);
});
test('名前：商品数量のLINE形式を購入者別に分ける',()=>{
 const {s,r}=fixture();
 const rows=parseBatchOrder('ホリ：黒糖ブレッド 2\n浅野：ミルクスティックパン ×1',s,r);
 assert.deepEqual(rows.map(x=>[x.buyerId,x.productId,x.qty]),[['hori','brown',2],['asano','milk',1]]);
});
test('保留一行を除外するだけで確定し、注文や固定注文は変わらない',()=>{
 const {s,r}=fixture();r.pendingImports=[{id:'pending',raw:'浅野',productName:'浅野',qty:0,kind:'personal',buyerId:''}];
 const before=structuredClone(r.orders);
 assert.equal(applyBatchOrder(s,r.id,[{...r.pendingImports[0],pendingId:'pending',ignored:true,held:true}]),0);
 assert.equal(r.pendingImports.length,0);assert.deepEqual(r.orders,before);validate(s);
});
test('商品候補は表記揺れと括弧の包装単位を扱い、曖昧な商品を自動確定しない',()=>{
 const {s,r}=fixture();
 r.products.push({id:'bread2',name:'くるみパン 2個入り',price:240,cost:130});
 r.products.push({id:'bread3',name:'くるみパン 3個入り',price:340,cost:190});
 assert.equal(samePack('くるみパン(2)',r.products.at(-1)),false);
 const row=parseBatchOrder('販売用\nくるみパン(2) 1',s,r)[0];
 assert.equal(row.qty,1);assert.equal(row.productId,'');
 assert.equal(row.options[0].id,'bread2');
 assert.equal(row.options.some(p=>p.id==='bread3'),false);
 assert.ok(productCandidates('ゆだね食パン',r.products).length<=5);
});

test('販売単位の省略・確認済み別名の競合は保留し、明示した本数と個数の確認済み対応だけを選ぶ',()=>{
 const {s,r}=fixture();
 r.products.push({id:'qa-one',name:'架空ロール 1個入り'}, {id:'qa-two',name:'架空ロール 2個入り'},
  {id:'qa-three',name:'架空ロール 3個入り'}, {id:'qa-linked',name:'架空ツイスト 2本',sourceName:'架空ツイスト 2本',verifiedImportNames:['架空ツイスト 2個入り']});
 const row=text=>parseBatchOrder('園内販売\n'+text,s,r)[0];
 assert.equal(row('架空ロール ×1').productId,'');
 for(const [count,id] of [[1,'qa-one'],[2,'qa-two'],[3,'qa-three']]){
  const x=row(`架空ロール ${count}個入り ×2`);assert.equal(x.productId,id);assert.equal(x.qty,2);
 }
 assert.equal(row('架空ロール 4個入り ×1').productId,'');
 assert.equal(row('架空ツイスト 2個入り ×3').productId,'qa-linked');
 assert.equal(row('架空ツイスト 3本 ×1').productId,'');
 assert.equal(samePack('架空ツイスト 3本',r.products.at(-1)),false);
 r.products.push({id:'qa-competing',name:'架空ツイスト 2個入り'});
 assert.equal(row('架空ツイスト 2個入り ×3').productId,'');
});
