import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,addSale,stockRemaining,validate,report,collections} from '../src/domain.js';
import {parseSalesPaste,planSalesPaste,applySalesPaste} from '../src/sales-paste.js';
import {externalSalesSummary} from '../src/external-sales-summary.js';
import {upgrade,setSalesOrderQuantities} from '../src/commerce.js';
function setup(){
 const s=initialState(); s.products.forEach(p=>{p.gross=300;p.cost=100;});s.productImports.push('2026-10');
 s.buyers=[{id:'qa-a',name:'検証甲',kana:'けんしょうこう',active:true,fixed:[]},{id:'qa-b',name:'検証乙',kana:'けんしょうおつ',active:false,fixed:[]}];
 s.aliases.buyers['こう']='qa-a';
 const r=newRound(s,'2026-10-16');s.rounds.push(r);setSalesOrderQuantities(s,r.id,{walnut:4,brown:3});
 r.status='納品済み';r.invoice=700;r.shortageConfirmation='no';upgrade(s);
 return {s,r,stock:s.stocks.find(x=>x.productId==='walnut'),stock2:s.stocks.find(x=>x.productId==='brown')};
}
const makeText=({stock,stock2})=>`10月16日着 園内販売記録
【購入者への振り分け】
${stock.name}
こう 1
検証甲 1
検証乙 1
【支払い済み】
${stock.name} 1
${stock2.name} 3
【支払い済みの内訳補足・重複登録禁止】
検証丙
${stock.name} 1
${stock2.name} 1
合計${stock.price+stock2.price}円`;
const options=r=>({date:r.date});
test('販売在庫のみ・別名・同一人の複数行・支払済み匿名・内訳非加算・通常選択外の確認・再読込と再実行',()=>{
 const f=setup(),{s,r,stock,stock2}=f,original=structuredClone(s),p=parseSalesPaste(makeText(f),s,r);
 assert.equal(p.rows.length,5);assert.equal(p.issues.length,0);
 let plan=planSalesPaste(s,r.id,p,options(r));assert.equal(Object.keys(plan.rowIssues).length,1);
 assert.throws(()=>applySalesPaste(s,r.id,p,options(r),'bad',plan),/照合/);assert.deepEqual(s,original);
 p.rows[2].confirmInactive=true;plan=planSalesPaste(s,r.id,p,options(r));
 assert.deepEqual(plan.issues,[]);assert.deepEqual(plan.stockIssues,{});assert.deepEqual(plan.rowIssues,{});
 assert.equal(plan.personal,stock.price*3);assert.equal(plan.paid,stock.price+stock2.price*3);
 const batch=applySalesPaste(s,r.id,p,options(r),'qa-batch',plan);assert.equal(s.sales.length,4);
 assert.equal(stockRemaining(s,stock),0);assert.equal(stockRemaining(s,stock2),0);assert.equal(externalSalesSummary(s,r).total,plan.paid);
 for(const k of Object.keys(original))if(k!=='sales')assert.deepEqual(s[k],original[k],k);
 const reloaded=JSON.parse(JSON.stringify(s));validate(reloaded);
 assert.equal(applySalesPaste(reloaded,r.id,p,options(r),'qa-batch',plan).requestId,batch.requestId);assert.deepEqual(reloaded,s);
 assert.equal(planSalesPaste(reloaded,r.id,p,options(r)).duplicate,true);
});
test('既存販売は明示照合だけ差し引く。未確認在庫は割当で更新し二重計上しない',()=>{
 const f=setup(),{s,r,stock,stock2}=f;
 addSale(s,stock,{date:r.date,qty:1,destinationType:'buyer',buyerId:'qa-a',chargeRoundId:r.id,paymentStatus:'later'});
 addSale(s,stock2,{date:r.date,qty:2,destinationType:'unknown',paymentStatus:'unconfirmed'});
 const old=structuredClone(s.sales[0]),p=parseSalesPaste(makeText(f),s,r);p.rows[2].confirmInactive=true;
 assert.equal(Object.keys(planSalesPaste(s,r.id,p,options(r)).stockIssues).length,2);
 const opts={date:r.date,confirmedStocks:[stock.id,stock2.id]},plan=planSalesPaste(s,r.id,p,opts);
 assert.deepEqual(plan.stockIssues,{});assert.deepEqual(plan.issues,[]);
 applySalesPaste(s,r.id,p,opts,'qa2',plan);assert.deepEqual(s.sales[0],old);assert.equal(stockRemaining(s,stock),0);assert.equal(stockRemaining(s,stock2),0);
 assert.equal(externalSalesSummary(s,r).total,plan.paid);validate(s);
});
test('購入者別・済記号・単価不一致・残数超過・別回・数量なしの見出し・補足不一致',()=>{
 const f=setup(),{s,r,stock,stock2}=f;
 const p=parseSalesPaste(`【購入者別】\n検証甲\n${stock.name} 1\n${stock2.name} 1 済`,s,r);
 assert.deepEqual(p.rows.map(x=>x.kind),['buyer','paid']);
 for(const text of [`11月16日着 園内販売記録\n【支払い済み】\n${stock.name} 1`,`【購入者への振り分け】\n${stock.name}`,`【支払い済み】\n${stock.name} 9`,`【支払い済み】\n${stock.name} 1 単価999円`,`【支払い済み】\n${stock.name} 1\n【支払い済みの内訳補足】\n検証丙\n${stock.name} 2\n合計1円`]){
  const parsed=parseSalesPaste(text,s,r),plan=planSalesPaste(s,r.id,parsed,options(r)),before=structuredClone(s);assert.throws(()=>applySalesPaste(s,r.id,parsed,options(r),'qa-fail',plan));assert.deepEqual(s,before);
 }
});
test('価格・在庫・既存請求の状態変化は古いプレビューを保存しない',()=>{
 const f=setup(),{s,r,stock}=f,p=parseSalesPaste(makeText(f),s,r);p.rows[2].confirmInactive=true;
 const plan=planSalesPaste(s,r.id,p,options(r));
 addSale(s,stock,{date:r.date,qty:1,destinationType:'external',paymentStatus:'paid'});
 const before=structuredClone(s);assert.throws(()=>applySalesPaste(s,r.id,p,options(r),'stale',plan));assert.deepEqual(s,before);
});
test('包装単位入りの明示見出し・通常選択外の別人・実際の入金日と既存現金は確認対象',()=>{
 const f=setup(),{s,r,stock}=f;
 stock.name='検証パン 2個';r.products.find(x=>x.id===stock.productId).name=stock.name;
 const p=parseSalesPaste('【購入者への振り分け】\n商品: 検証パン 2個\n検証甲 1\n【支払い済み】\n検証パン 2個 1',s,r);
 assert.equal(p.rows.length,2);assert.equal(p.rows[0].stockId,stock.id);assert.equal(p.rows[0].qty,1);
 s.collectionEntries.push({id:'qa-receipt',roundId:r.id,date:r.date,buyerId:'qa-a',received:300});
 const plan=planSalesPaste(s,r.id,p,options(r));
 assert.ok(plan.issues.some(x=>x.includes('既存入金')));
 assert.ok(plan.stockIssues[stock.id].some(x=>x.includes('請求・集金')));
 const wrong=parseSalesPaste('【支払い済み】\n検証パン 3個 1',s,r);
 assert.equal(wrong.rows[0].stockId,'');assert.ok(planSalesPaste(s,r.id,wrong,options(r)).rowIssues[0]);
 const dated=parseSalesPaste('【支払い済み】\n検証パン 2個 1\n【支払い済みの内訳補足】\n検証丙\n検証パン 2個 1\n合計'+stock.price+'円\n検証丙ともに10月17日支払い済み。',s,r);
 assert.ok(planSalesPaste(s,r.id,dated,options(r)).supplements[0].issues.some(x=>x.includes('支払日')));
});
