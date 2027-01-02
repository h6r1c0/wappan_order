import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,validate,collectionDueItems} from '../src/domain.js';
import {receiveDueItem,receiveCollection} from '../src/collection-workflow.js';
import {roundProgress,roundWorkSummary,closeRoundWithCarry} from '../src/round-progress.js';

function fixture(){
 const s=initialState(),r=newRound(s,'2026-09-11');s.rounds.push(r);
 r.status='納品済み';r.shortageConfirmation='none';r.invoice=100;
 r.products=[{id:'brown',name:'黒糖ブレッド',price:430,cost:null}];
 r.orders.hori={name:'堀',quantities:{brown:1}};
 return {s,r};
}
test('精算と集金を分離し、今回分を全額受け取ると過去未収を残して自動完了',()=>{
 const {s,r}=fixture();
 s.receivableItems.push({id:'prior',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:50,reason:'未払い / 未受取',note:''});
 assert.equal(roundProgress(s,r).status,'集金中');
 const item=`round:${r.id}:hori`;
 receiveDueItem(s,r.id,'hori',item);
 assert.equal(collectionDueItems(s,r.id,'hori').items.find(x=>x.id==='prior').balance,50);
 assert.deepEqual([roundProgress(s,r).status,roundProgress(s,r).carry],['完了',false]);
 assert.equal(s.collectionEntries.length,1);
});
test('繰越は請求と現金を変更せず、後日回収で黄色表示だけ消す',()=>{
 const {s,r}=fixture();const old=structuredClone(s);
 const close=closeRoundWithCarry(s,r.id);
 assert.ok(close.id);assert.equal(roundProgress(s,r).status,'完了');assert.equal(roundProgress(s,r).carry,true);
 assert.equal(s.collectionEntries.length,old.collectionEntries.length);
 assert.deepEqual(s.receivableItems,old.receivableItems);
 assert.throws(()=>closeRoundWithCarry(s,r.id),/記録済み/);
 validate(s);
 const next=newRound(s,'2026-10-16');s.rounds.push(next);
 receiveDueItem(s,next.id,'hori',`round:${r.id}:hori`);
 assert.equal(roundProgress(s,r).status,'完了');assert.equal(roundProgress(s,r).carry,false);
 assert.equal(s.collectionEntries.length,1);
});
test('請求訂正により繰越時より未収が増えると自動完了せず再確認する',()=>{
 const {s,r}=fixture();closeRoundWithCarry(s,r.id);
 const first=r.collectionClose;
 r.products[0].price=500;
 const progress=roundProgress(s,r);
 assert.equal(progress.status,'集金中');assert.equal(progress.increased,true);
 closeRoundWithCarry(s,r.id);
 assert.equal(roundProgress(s,r).status,'完了');
 assert.equal(r.collectionClose.history[0].id,first.id);
 assert.equal(r.collectionClose.history[0].balances[`round:${r.id}:hori`],430);
 assert.equal(r.collectionClose.balances[`round:${r.id}:hori`],500);
 validate(s);
});
test('後の注文回に充当先未確定の現金が入っても保存済み集金終了は解除しない',()=>{
 const {s,r}=fixture();const closed=closeRoundWithCarry(s,r.id);
 const next=newRound(s,'2026-10-30');s.rounds.push(next);
 receiveCollection(s,{roundId:next.id,buyerId:'hori',received:500,reason:'多く受け取ったので次回へ預かる'});
 assert.equal(r.collectionClose.id,closed.id);
 assert.deepEqual([roundProgress(s,r).status,roundProgress(s,r).carry,roundProgress(s,r).due.total],['完了',true,430]);
 assert.equal(collectionDueItems(s,next.id,'hori').items.find(x=>x.roundId===r.id).balance,430);
 validate(JSON.parse(JSON.stringify(s)));
});
test('終了後の新しい要確認事項は、終了履歴を残したまま再確認に戻す',()=>{
 const {s,r}=fixture();closeRoundWithCarry(s,r.id);
 s.collectionCases=[{id:'new-case',roundId:r.id,buyerId:'hori',status:'pending'}];
 assert.equal(roundProgress(s,r).status,'集金中');
 assert.equal(roundProgress(s,r).issues.some(x=>x.target==='cases'),true);
 assert.ok(r.collectionClose.id);
});
test('納品や利益未確定を未収繰越で飛ばせない',()=>{
 const {s,r}=fixture();r.invoice=null;
 assert.equal(roundProgress(s,r).status,'納品済み');
 assert.match(roundProgress(s,r).issues[0].message,/納品書/);
 assert.throws(()=>closeRoundWithCarry(s,r.id),/納品書/);
});
test('旧保存値「精算済み」を変更せず集金中へ表示し、保存形式は互換',()=>{
 const {s,r}=fixture();r.status='精算済み';
 assert.equal(roundProgress(s,r).status,'集金中');
 assert.equal(validate(s),s);
 assert.equal(r.status,'精算済み');
});
test('保存済みのおやつ請求に必要な対象数が未確定なら終了できない',()=>{
 const {s,r}=fixture();
 const event={id:'snack',roundId:r.id,date:r.date,name:'おやつ',test:false,
  lines:[{id:'line',name:'パン',qty:1,used:1,cost:100}],
  billing:{label:'おやつ',fiscal:[],household:[],groups:[]}};
 s.events.push(event);r.eventIds.push(event.id);
 assert.equal(roundProgress(s,r).status,'集金中');
 assert.match(roundProgress(s,r).issues[0].message,/おやつ・財政請求/);
 assert.throws(()=>closeRoundWithCarry(s,r.id),/おやつ・財政請求/);
});
test('販売の残数とおやつ仕分けを一覧に出しても、確定済み個人請求は別に残す',()=>{
 const {s,r}=fixture();
 const st={id:'pending-stock',roundId:r.id,date:r.date,name:'運動会パン',qty:3,cost:100,price:150,test:false};
 s.stocks.push(st);r.stockIds.push(st.id);
 const e={id:'pending-snack',roundId:r.id,date:r.date,name:'おやつ',test:false,lines:[{id:'snack-line',name:'長い名前のパン',qty:2,used:0,cost:100}],snackDraft:{label:'',fiscal:[],household:[],groups:[]}};
 s.events.push(e);r.eventIds.push(e.id);
 const summary=roundWorkSummary(s,r);
 assert.ok(summary.includes('販売用の残数・販売先を確認'));
 assert.ok(summary.includes('おやつの仕分け途中'));
 assert.equal(collectionDueItems(s,r.id,'hori').items.find(x=>x.roundId===r.id).balance,430);
});

test('実績・練習区分は未収繰越終了、再読込、後日回収の進捗と独立する',async()=>{
 const {report}=await import('../src/domain.js');
 for(const isTest of [false,true]){
  let {s,r}=fixture();r.test=isTest;
  const before=structuredClone(r.orders);
  const inReport=()=>report(s,'2026-04-01','2027-03-31',2026).rows.some(x=>x.id===r.id);
  assert.equal(inReport(),!isTest);
  assert.equal(roundProgress(s,r).status,'集金中');
  const close=closeRoundWithCarry(s,r.id);
  assert.equal(roundProgress(s,r).status,'完了');
  assert.equal(roundProgress(s,r).carry,true);
  assert.equal(r.test,isTest);
  assert.equal(s.collectionEntries.length,0);
  assert.equal(inReport(),!isTest);
  s=JSON.parse(JSON.stringify(s));r=s.rounds.find(x=>x.id===r.id);
  assert.equal(r.test,isTest);assert.equal(r.collectionClose.id,close.id);
  const next=newRound(s,'2026-10-16',isTest);s.rounds.push(next);
  receiveDueItem(s,next.id,'hori',`round:${r.id}:hori`);
  assert.equal(r.test,isTest);assert.equal(next.test,isTest);
  assert.deepEqual(r.orders,before);
  assert.equal(roundProgress(s,r).status,'完了');
  assert.equal(roundProgress(s,r).carry,false);
  assert.equal(s.collectionEntries.length,1);
  assert.equal(inReport(),!isTest);
  validate(s);
 }
});
