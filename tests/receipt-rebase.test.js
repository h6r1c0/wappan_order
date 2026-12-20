import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,collectionDueItems,collectionPosition} from '../src/domain.js';
import {receiveDueItem} from '../src/collection-workflow.js';
import {receiptIntent,savedReceipt} from '../src/save-recovery.js';
import {rebaseReceipt} from '../src/receipt-rebase.js';
import {upgrade} from '../src/commerce.js';

const setup=()=>{
  const state=initialState();
  const past=newRound(state,'2026-05-07'),current=newRound(state,'2026-05-21');
  state.rounds.push(past,current);
  for(const [round,amount] of [[past,570],[current,350]]){
    round.collectionLive=true;
    round.products=[{id:`item-${amount}`,name:'架空商品',price:amount,cost:100,category:'パン'}];
    round.orders.hori={name:'架空購入者',quantities:{[`item-${amount}`]:1}};
  }
  upgrade(state);
  return {state,past,current};
};
const attempt=(state,roundId,itemId)=>{
  const change=s=>receiveDueItem(s,roundId,'hori',itemId);
  const next=structuredClone(state);change(next);
  return {change,next,intent:receiptIntent(state,next)};
};

test('無関係な先行更新後に未収と今回分を順に保存し、再読込しても二重登録しない',()=>{
  const {state,past,current}=setup();
  const pastId=`round:${past.id}:hori`,currentId=`round:${current.id}:hori`;
  const first=attempt(state,current.id,pastId);
  assert.equal(first.intent.received,570);
  const updated=structuredClone(state);updated.products[0].name+='（改訂）';
  const rebased=rebaseReceipt(state,first.next,first.intent,updated,first.change);
  assert.ok(rebased);
  assert.equal(rebased.products[0].name,updated.products[0].name);
  assert.equal(collectionDueItems(rebased,current.id,'hori').items.find(x=>x.id===pastId).balance,0);
  const second=attempt(rebased,current.id,currentId);
  assert.equal(second.intent.received,350);
  assert.equal(collectionPosition(second.next,current.id,'hori').balance,0);
  const loaded=JSON.parse(JSON.stringify(second.next));
  assert.deepEqual(loaded.collectionEntries.filter(x=>x.buyerId==='hori').map(x=>x.received),[570,350]);
  assert.ok(savedReceipt(loaded,first.intent));
  assert.ok(savedReceipt(loaded,second.intent));
  assert.throws(()=>second.change(loaded),/対象の未収を確認/);
});

test('同じ請求が先に受け取られた場合や金額が変わった場合は自動再保存しない',()=>{
  const {state,past,current}=setup(),itemId=`round:${past.id}:hori`;
  const first=attempt(state,current.id,itemId);
  assert.equal(rebaseReceipt(state,first.next,first.intent,first.next,first.change),null);
  const changed=structuredClone(state);changed.rounds.find(x=>x.id===past.id).products[0].price=600;
  assert.equal(rebaseReceipt(state,first.next,first.intent,changed,first.change),null);
});
