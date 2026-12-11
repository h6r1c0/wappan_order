import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,collectionDueItems,validate,report} from '../src/domain.js';
import {allocateReceivedCash,collectionCashLedger,collectionCashView} from '../src/receipt-cash.js';
import {closeRoundWithCarry,roundProgress} from '../src/round-progress.js';

function fixture(){
 const s=initialState(),sep=newRound(s,'2026-09-11',false),oct=newRound(s,'2026-10-16',true),later=newRound(s,'2026-10-30',true);
 s.rounds.push(sep,oct,later);sep.collectionLive=true;oct.collectionLive=true;
 for(const r of [sep,oct,later]){r.status='納品済み';r.shortageConfirmation='none';r.invoice=100;r.products=[{id:'brown',name:'黒糖ブレッド',price:100,cost:null}];}
 return {s,sep,oct,later};
}
function charge(r,buyer,amount){r.products.find(p=>p.id==='brown').price=amount;r.orders[buyer]={name:buyer,quantities:{brown:1}};}
function cash(s,round,buyer,amount,itemId){
 const entry={id:`test-receipt-${s.collectionEntries.length}`,roundId:round.id,buyerId:buyer,date:round.date,received:amount,adjustment:0,
  reason:'一部しか受け取っていない',note:'実際の受取',...(itemId?{itemId}:{})};
 s.collectionEntries.push(entry);return entry;
}
test('精算済み9月の現金を今回の受取合計から外し、10月のまとめ集金と7月未収・預かりは維持',()=>{
 const {s,sep,oct,later}=fixture();
 charge(sep,'hori',1650);cash(s,sep,'hori',1650,`round:${sep.id}:hori`);
 assert.equal(roundProgress(s,sep).status,'完了');
 charge(oct,'hori',1000);charge(later,'hori',1500);
 // 別の人に未収があるため、10月16日分は「未収を残して終了」している。
 oct.orders.asano={name:'浅野',quantities:{brown:1}};
 closeRoundWithCarry(s,oct.id);
 s.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'7月分未収'});
 const laterCash=cash(s,later,'hori',1500,`round:${later.id}:hori`);
 const octCash=cash(s,later,'hori',1100,`round:${oct.id}:hori`);
 // 100円を新しい現金と扱わず、同じ受取の残額として保持。
 allocateReceivedCash(s,octCash.id,[{itemId:`round:${oct.id}:hori`,amount:1000}],{heldPurpose:'credit'});
 const view=collectionCashView(s,later.id,'hori');
 assert.deepEqual([view.received,view.allocated,view.ledger.remaining,view.history.length,view.receipts.length],[2600,2500,100,1,2]);
 assert.equal(view.breakdown.find(x=>x.roundId===oct.id).unpaid,0);
 assert.equal(collectionDueItems(s,later.id,'hori').items.find(x=>x.id==='july').balance,1670);
 assert.equal(collectionCashLedger(s,later.id,'hori').received,4250);
 assert.equal(laterCash.received,1500);validate(s);
});
test('前回の受取余剰50円を現金受取に二重計上せず、10月16日の差引請求額を示す',()=>{
 const {s,sep,oct,later}=fixture();
 charge(sep,'hori',1020);charge(oct,'hori',1220);charge(later,'hori',380);
 const original=cash(s,sep,'hori',1070);
 allocateReceivedCash(s,original.id,[{itemId:`round:${sep.id}:hori`,amount:1020},{itemId:`round:${oct.id}:hori`,amount:50}],{heldPurpose:'credit'});
 assert.equal(roundProgress(s,sep).status,'完了');
 oct.orders.asano={name:'浅野',quantities:{brown:1}};
 closeRoundWithCarry(s,oct.id);
 cash(s,oct,'hori',1170,`round:${oct.id}:hori`).date='2026-12-10';
 const view=collectionCashView(s,later.id,'hori'),line=view.breakdown.find(x=>x.roundId===oct.id);
 assert.deepEqual([view.received,view.allocated,view.history.length],[1170,1170,1]);
 assert.deepEqual([line.total,line.priorCredit,line.cashApplied,line.unpaid,line.otherApplied],[1220,50,1170,0,0]);
 assert.equal(collectionDueItems(s,later.id,'hori').items.find(x=>x.roundId===later.id).balance,380);
 assert.equal(view.ledger.received,2240);validate(s);
});
test('後の注文回から過去の未収を回収した受取と未確定の充当操作を隠さない',()=>{
 const {s,sep,oct,later}=fixture();
 charge(sep,'hori',100);cash(s,sep,'hori',100,`round:${sep.id}:hori`);
 charge(oct,'hori',400);
 const receipt=cash(s,later,'hori',500);
 const view=collectionCashView(s,oct.id,'hori');
 assert.equal(view.received,500);
 assert.equal(view.receipts[0].entry.id,receipt.id);
 assert.equal(view.ledger.receipts.length,2);
 assert.equal(collectionDueItems(s,oct.id,'hori').items.find(x=>x.roundId===oct.id).balance,400);
});
test('おやつ代の請求訂正を現金受取と分離して内訳に示す',()=>{
 const {s,sep,oct,later}=fixture();
 charge(sep,'hori',1650);cash(s,sep,'hori',1650,`round:${sep.id}:hori`);
 charge(oct,'hori',2500);
 s.events.push({id:'snack',roundId:oct.id,billing:{household:[]},
  billingHistory:[{billing:{household:[{buyerId:'hori',qty:1,unitPrice:100}]}}]});
 const view=collectionCashView(s,later.id,'hori');
 const line=view.breakdown.find(x=>x.roundId===oct.id);
 assert.deepEqual([line.total,line.correction,line.total-line.correction],[2500,-100,2600]);
});
test('前回を未収繰越で終了していても、今回の納品より前に受け取った現金は今回合計へ混ぜない',()=>{
 const {s,sep,oct,later}=fixture();
 charge(sep,'hori',100);cash(s,sep,'hori',100,`round:${sep.id}:hori`);
 charge(oct,'hori',400);oct.orders.asano={name:'浅野',quantities:{brown:1}};
 closeRoundWithCarry(s,oct.id);
 const early=cash(s,oct,'hori',400,`round:${oct.id}:hori`);
 const view=collectionCashView(s,later.id,'hori');
 assert.equal(view.received,0);
 assert.equal(view.history.some(x=>x.entry.id===early.id),true);
 assert.equal(view.ledger.received,500);
});
test('通常受取は内訳を増やさず、返金待ちと年次集計・保存原本を変えない',()=>{
 const {s,oct,later}=fixture();
 charge(later,'hori',100);
 const paid=cash(s,later,'hori',100,`round:${later.id}:hori`);
 const held=cash(s,later,'asano',150);
 allocateReceivedCash(s,held.id,[],{heldPurpose:'refund-pending'});
 const before=structuredClone(s),year=report(s,'2026-01-01','2026-12-31',2026);
 const ordinary=collectionCashView(s,later.id,'hori'),pending=collectionCashView(s,later.id,'asano');
 assert.deepEqual([ordinary.received,ordinary.allocated,ordinary.breakdown.some(x=>x.priorCredit||x.otherApplied||x.correction)],[100,100,false]);
 assert.deepEqual([pending.received,pending.ledger.refundPending],[150,150]);
 assert.deepEqual(s,before);assert.deepEqual(report(s,'2026-01-01','2026-12-31',2026),year);
 assert.equal(paid.received,100);
});
test('精算済み回の未解決預かりは今回の現金合計に入れず、充当可能な原本として残す',()=>{
 const {s,sep,later}=fixture();
 charge(sep,'hori',100);charge(later,'hori',80);
 const old=cash(s,sep,'hori',150);
 allocateReceivedCash(s,old.id,[{itemId:`round:${sep.id}:hori`,amount:100}],{heldPurpose:'credit'});
 assert.equal(roundProgress(s,sep).status,'完了');
 const view=collectionCashView(s,later.id,'hori');
 assert.equal(view.received,0);
 assert.equal(view.ledger.remaining,50);
 assert.equal(view.history.find(x=>x.entry.id===old.id)?.remaining,50);
 validate(s);
});
