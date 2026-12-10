import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,collectionDueItems,collectionPosition,validate} from '../src/domain.js';

test('旧実績の手動未収をテスト表示中も残し、旧受取の余剰を後の請求へ流さない',()=>{
  const s=initialState();
  const sep=newRound(s,'2026-09-11',false),oct=newRound(s,'2026-10-16',true),later=newRound(s,'2026-10-30',true);
  s.rounds.push(sep,oct,later);sep.collectionLive=true;oct.collectionLive=true;
  for(const [round,amount] of [[sep,600],[oct,900],[later,300]]){
    round.orders.hori={name:'堀',quantities:{brown:1}};
    round.products.find(p=>p.id==='brown').price=amount;
  }
  s.receivableItems.push({id:'opening',kind:'opening',buyerId:'hori',date:'2026-08-07',amount:40,reason:'未払い / 未受取',note:'前回分'});
  s.collectionEntries.push({id:'sep-cash',roundId:sep.id,buyerId:'hori',date:'2026-10-23',received:640,adjustment:0,reason:'前回の不足分をまとめて受け取った',note:'前回分'});
  const due=collectionDueItems(s,later.id,'hori');
  assert.equal(due.items.find(i=>i.id==='opening').balance,0);
  assert.equal(due.items.find(i=>i.roundId===sep.id).balance,0);
  assert.equal(due.items.find(i=>i.roundId===oct.id).balance,900);
  assert.equal(due.credit,0);
  const position=collectionPosition(s,later.id,'hori');
  assert.equal(position.carry,900);
  assert.equal(position.current,300);
  assert.equal(position.balance,1200);
  validate(s);
});

test('旧実績と手動未収の二つの請求先に対する一部受取は、充当先を推測しない',()=>{
  const s=initialState(),sep=newRound(s,'2026-09-11',false),later=newRound(s,'2026-10-30',true);
  s.rounds.push(sep,later);sep.collectionLive=true;
  sep.orders.hori={name:'堀',quantities:{brown:1}};
  sep.products.find(p=>p.id==='brown').price=600;
  s.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:700,reason:'未払い / 未受取',note:'旧未収'});
  s.collectionEntries.push({id:'old',roundId:sep.id,buyerId:'hori',date:'2026-10-23',received:600,adjustment:0,reason:'一部しか受け取っていない',note:'受取'});
  const due=collectionDueItems(s,later.id,'hori');
  assert.equal(due.items.find(x=>x.id==='july').balance,700);
  assert.equal(due.items.find(x=>x.roundId===sep.id).balance,600);
  assert.equal(due.unallocated,600);
  assert.equal(due.credit,0);
  validate(s);
});

test('旧精算済み記録と同じ回の現金受取を二重充当せず、先行未収を保持',()=>{
  const s=initialState(),sep=newRound(s,'2026-09-11',false),later=newRound(s,'2026-10-30',true);
  s.rounds.push(sep,later);sep.collectionLive=true;
  sep.orders.hori={name:'堀',quantities:{brown:1}};
  sep.products.find(p=>p.id==='brown').price=600;
  s.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:700,reason:'未払い / 未受取',note:'旧未収'});
  s.collectionReconciliations.push({id:'paid',roundId:sep.id,buyerId:'hori',amount:600,note:'当時の精算確認'});
  s.collectionEntries.push({id:'cash',roundId:sep.id,buyerId:'hori',date:'2026-10-23',received:600,adjustment:0,reason:'一部しか受け取っていない',note:'受取'});
  const due=collectionDueItems(s,later.id,'hori');
  assert.equal(due.items.find(x=>x.id==='july').balance,700);
  assert.equal(due.items.find(x=>x.roundId===sep.id).balance,0);
  assert.equal(due.unallocated,600);
  assert.equal(due.appliedByReceipt.cash,undefined);
  const position=collectionPosition(s,later.id,'hori');
  assert.equal(position.carry,700);
  assert.equal(position.balance,700);
  validate(s);
});

test('支払済み確認と同じ請求への明示充当が重複しても、古い未収を消さず要確認にする',()=>{
  const s=initialState(),sep=newRound(s,'2026-09-11',false),later=newRound(s,'2026-10-30',true);
  s.rounds.push(sep,later);sep.collectionLive=true;
  sep.orders.hori={name:'堀',quantities:{brown:1}};
  sep.products.find(p=>p.id==='brown').price=600;
  s.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:700,reason:'未払い / 未受取',note:'旧未収'});
  s.collectionReconciliations.push({id:'paid',roundId:sep.id,buyerId:'hori',amount:600,note:'当時の精算確認'});
  s.collectionEntries.push({id:'cash',roundId:sep.id,buyerId:'hori',date:'2026-10-23',received:600,adjustment:0,reason:'一部しか受け取っていない',note:'受取'});
  (s.collectionAllocations??=[]).push({id:'allocation',entryId:'cash',roundId:sep.id,buyerId:'hori',parts:[{itemId:`round:${sep.id}:hori`,amount:600}],held:0,heldPurpose:'credit',reason:'記録済み'});
  const due=collectionDueItems(s,later.id,'hori');
  assert.equal(due.items.find(x=>x.id==='july').balance,700);
  assert.equal(due.items.find(x=>x.roundId===sep.id).balance,0);
  assert.equal(due.unallocated,600);
  assert.equal(due.conflicted,600);
  assert.equal(due.appliedByReceipt.cash,undefined);
  validate(s);
});

test('対象を指定した受取後に請求を減額しても、余りを別の未収に使わない',()=>{
  const s=initialState(),old=newRound(s,'2026-09-11',false),r=newRound(s,'2026-10-16',true),next=newRound(s,'2026-10-30',true);
  s.rounds.push(old,r,next);old.collectionLive=true;
  r.orders.hori={name:'堀',quantities:{brown:1}};
  r.products.find(p=>p.id==='brown').price=900;
  s.receivableItems.push({id:'old-claim',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:700,reason:'未払い / 未受取',note:'旧未収'});
  s.collectionEntries.push({id:'cash',roundId:next.id,buyerId:'hori',date:'2026-11-29',received:1000,adjustment:0,itemId:`round:${r.id}:hori`,reason:'全額受取',note:'受取'});
  const due=collectionDueItems(s,next.id,'hori');
  assert.equal(due.items.find(x=>x.id==='old-claim').balance,700);
  assert.equal(due.items.find(x=>x.roundId===r.id).balance,0);
  assert.equal(due.held,100);
  assert.equal(due.appliedByReceipt.cash[0].amount,900);
  validate(s);
});
