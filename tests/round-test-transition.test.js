import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound,setTest} from '../src/domain.js';

test('テスト注文回から実績へ、同日のその他販売区分も揃える',()=>{
  const s=initialState(),r=newRound(s,'2026-11-27',true);s.rounds.push(r);
  s.otherSales=[{id:'other',date:r.date,test:true,allocations:[{chargeRoundId:r.id,buyerId:'buyer',qty:1}]}];
  setTest(s,r,false);
  assert.equal(r.test,false);
  assert.equal(s.otherSales[0].test,false);
  setTest(s,r,false);
  assert.equal(s.otherSales[0].test,false);
});

test('同じ納品日の実績がある場合は切替を止める',()=>{
  const s=initialState(),r=newRound(s,'2026-11-27',true);s.rounds.push(r);
  s.rounds.push(newRound(s,'2026-11-27',false));
  assert.throws(()=>setTest(s,r,false),/同じ納品日/);
  assert.equal(r.test,true);
});
