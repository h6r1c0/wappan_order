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

test('実績切替と購入者の確認を区別し、年度集計に一度だけ反映する',async()=>{
 const {roundTestBuyers,promoteRoundTestBuyers,report,collections,roundRevenue}=await import('../src/domain.js');
 const {upgrade,setSalesOrderQuantities}=await import('../src/commerce.js');
 const s=upgrade(initialState()),r=newRound(s,'2026-11-27',true);s.rounds.push(r);
 s.buyers.push({id:'case-buyer',name:'架空購入者',active:false,testOnly:true,fixed:[]});
 s.buyers.push({id:'unrelated',name:'架空別人',active:false,testOnly:true,fixed:[]});
 r.orders['case-buyer']={name:'架空購入者',quantities:{milk:2}};
 setSalesOrderQuantities(s,r.id,{milk:1});
 const before=structuredClone(r.orders),cash=structuredClone(s.collectionEntries),amount=roundRevenue(r);
 assert.equal(report(s,'2026-04-01','2027-03-31',2026).rows.some(x=>x.id===r.id),false);
 assert.deepEqual(roundTestBuyers(s,r).map(b=>b.id),['case-buyer']);
 assert.throws(()=>promoteRoundTestBuyers(s,r,[]),/確認し直して/);
 promoteRoundTestBuyers(s,r,['case-buyer']);setTest(s,r,false);
 assert.equal(s.buyers.find(b=>b.id==='unrelated').testOnly,true);
 assert.equal(s.buyers.find(b=>b.id==='case-buyer').active,true);
 assert.deepEqual(r.orders,before);assert.deepEqual(s.collectionEntries,cash);
 assert.ok(s.stocks.filter(st=>st.roundId===r.id).every(st=>!st.test));
 const rows=report(s,'2026-04-01','2027-03-31',2026).rows.filter(x=>x.id===r.id);
 assert.equal(rows.length,1);assert.equal(rows[0].revenue,amount);
 assert.equal(collections(s,'','',r.id).find(x=>x.id==='case-buyer').total,amount);
 assert.equal(rows[0].provisional,true);
});
