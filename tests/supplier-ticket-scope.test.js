import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState,newRound} from '../src/domain.js';
import {linkProcurementGroup} from '../src/procurement-groups.js';
import {neededLines,planDispatch} from '../src/supplier-order.js';
import {supplierTicketVersion,partitionSupplierTickets} from '../src/supplier-ticket-scope.js';

async function fixture(){
 const s=initialState();
 s.products.push({id:'special',name:'架空季節パン3個',category:'パン',mode:'manual',manual:300,active:true},
   {id:'legacy-special',name:'架空季節パン3個入り',category:'パン',mode:'manual',manual:280,active:true});
 const r=newRound(s,'2026-12-18');s.rounds.push(r);
 r.orders={a:{name:'架空購入者',quantities:{special:1,'legacy-special':2,bread:1}}};
 linkProcurementGroup(s,r.id,{name:'架空季節パン3個',primaryId:'special',memberIds:['special','legacy-special'],evidence:'架空の同一性確認'});
 // Synthetic byte sequence only for version identity, not layout or rendering.
 const form={id:'special-form',name:'季節菓子の架空票',kind:'sweets',month:'2026-12',pdf:btoa('%PDF-1.4\nsynthetic version one'),rows:[]};
 s.supplierTemplates.push(form);
 const t={id:'t1',templateId:form.id,templateVersion:await supplierTicketVersion(form),deliveryDate:r.date,supplierDeadline:'2026-12-04',evidence:'架空の別票と個別締切の照合',products:[{productId:'special',unit:{size:3,unit:'個'}}]};
 return {s,r,t,form};
}
test('通常と別注文票を商品ID・版・納品日・個別締切で分離し、同一商品と既送付差分を保護',async()=>{
 const {s,r,t}=await fixture();
 s.supplierDispatches.push({id:'sent',roundId:r.id,status:'sent',lines:[{productId:'special',qty:1,slicedQty:0}]});
 const before=structuredClone(s);
 const p=await partitionSupplierTickets(s,r,[t]);
 assert.equal(p.normal.find(l=>l.id==='bread').qty,1);
 assert.equal(p.normal.some(l=>l.id==='special'),false);
 assert.equal(p.tickets[0].lines[0].qty,2);
 assert.equal(p.tickets[0].lines[0].ordered,1);
 assert.equal(p.tickets[0].supplierDeadline,'2026-12-04');
 assert.deepEqual([...p.normal,...p.tickets.flatMap(x=>x.lines)].sort((a,b)=>a.id.localeCompare(b.id)),neededLines(s,r).sort((a,b)=>a.id.localeCompare(b.id)));
 assert.deepEqual(s,before);
});
test('別票の期限・版・対象回・販売単位の不一致、同一商品の重複割当を拒否',async()=>{
 const cases=[
  (s,r,t)=>t.deliveryDate='2026-12-11',
  (s,r,t)=>t.supplierDeadline='2026-12-19',
  (s,r,t)=>t.supplierDeadline='2026-02-30',
  (s,r,t)=>t.evidence='',
  (s,r,t)=>t.templateVersion='old',
  (s,r,t)=>s.supplierTemplates[0].deliveryDate='2026-12-11',
  (s,r,t)=>s.supplierTemplates[0].month='2026-11',
  (s,r,t)=>Object.assign(s.supplierTemplates[0],{validFrom:'2026-10',validTo:'2026-11'}),
  (s,r,t)=>s.supplierTemplates[0].validFrom='2026-12',
  (s,r,t)=>s.supplierTemplates[0].pdf=btoa('%PDF-1.4\nnew version'),
  (s,r,t)=>t.products[0].productId='missing',
  (s,r,t)=>t.products[0].unit.size=6,
  (s,r,t)=>t.products.push({productId:'legacy-special',unit:{size:3,unit:'個'}}),
 ];
 for(const change of cases){const {s,r,t}=await fixture();change(s,r,t);const before=structuredClone(s);
  await assert.rejects(()=>partitionSupplierTickets(s,r,[t]));assert.deepEqual(s,before);}
 const {s,r,t,form}=await fixture();
 const same={...form,id:'same-source'};s.supplierTemplates.push(same);
 await assert.rejects(()=>partitionSupplierTickets(s,r,[t,{...t,id:'t2',templateId:same.id}]),/原本が重複/);
 const next={...form,id:'special-second-form',pdf:btoa('%PDF-1.4\nsecond form')};s.supplierTemplates.push(next);
 const version=await supplierTicketVersion(next);
 await assert.rejects(()=>partitionSupplierTickets(s,r,[t,{...t,id:'t2',templateId:next.id,templateVersion:version,products:[{productId:'legacy-special',unit:{size:3,unit:'個'}}]}]),/複数/);
});
test('関係が未確認のときは通常動作を保持し、別票スコープ成立後も自動記入の安全停止を解除しない',async()=>{
 const {s,r,t,form}=await fixture();
 assert.deepEqual((await partitionSupplierTickets(s,r)).normal,neededLines(s,r));
 assert.equal((await partitionSupplierTickets(s,r,[t])).tickets.length,1);
 assert.throws(()=>planDispatch(s,r,form),/記入位置/);
});

test('別票の対象期間と減数の受理は分けて照合し、未受理の減数を再発注可能数へ戻さない',async()=>{
 const {s,r,t,form}=await fixture();
 Object.assign(form,{month:'2026-11',validFrom:'2026-11',validTo:'2027-01'});
 s.supplierDispatches.push(
  {id:'sent',roundId:r.id,status:'sent',lines:[{productId:'special',qty:4,slicedQty:0}]},
  {id:'reduction',roundId:r.id,status:'sent',lines:[{productId:'special',qty:-1,slicedQty:0}]});
 const pending=await partitionSupplierTickets(s,r,[t]);
 assert.equal(pending.tickets[0].lines[0].qty,-1);
 assert.equal(pending.tickets[0].lines[0].ordered,4);
 assert.deepEqual(pending.tickets[0].pendingReductions,[{productId:'special',dispatchId:'reduction'}]);
 // Even when current demand equals the pre-reduction send, a pending
 // supplier response remains visible and must not be treated as settled.
 r.orders.a.quantities.special=2;
 const equal=(await partitionSupplierTickets(s,r,[t])).tickets[0];
 assert.deepEqual(equal.lines,[]);assert.equal(equal.pendingReductions.length,1);
 r.orders.a.quantities.special=1;
 s.supplierDispatches[1].acceptedAt='2026-12-06T00:00:00Z';
 const accepted=await partitionSupplierTickets(s,r,[t]);
 assert.deepEqual(accepted.tickets[0].lines,[]);
 assert.deepEqual(accepted.tickets[0].pendingReductions,[]);
 assert.equal(accepted.normal.find(x=>x.id==='bread').qty,1);
});
