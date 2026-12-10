import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initialState,newRound,collectionDueItems,collectionPosition,validate} from '../src/domain.js';
import {cancelOpeningReceivable,receiveCollection} from '../src/collection-workflow.js';

function caseState(){
 const s=initialState();
 const rounds=[['2026-09-11',1020],['2026-10-16',1220],['2026-10-30',380]].map(([date,price],i)=>{
  const r=newRound(s,date);r.products=[{id:`p${i}`,name:`商品${i}`,category:'パン',price,cost:price}];
  r.orders.hori={name:'堀',quantities:{[`p${i}`]:1}};s.rounds.push(r);return r;
 });
 const bogus={id:'bogus-opening',kind:'opening',buyerId:'hori',date:'2026-08-07',amount:50,reason:'未払い / 未受取',note:'前回の不足分を今回受取'};
 s.receivableItems.push(bogus);
 s.collectionEntries.push({id:'old-cash',roundId:rounds[0].id,buyerId:'hori',date:'2026-10-23',received:1070,adjustment:0,note:'前回の不足分をまとめて受け取った',reason:'前回の不足分をまとめて受け取った'});
 return {s,rounds,bogus};
}

test('誤った50円の導入前未収だけを履歴付きで無効化し、元の現金を維持して後日1170円を一件だけ受け取る',()=>{
 const {s,rounds,bogus}=caseState(),old=structuredClone(s.collectionEntries[0]);
 assert.equal(collectionDueItems(s,rounds[2].id,'hori').items.find(x=>x.id===bogus.id).balance,0);
 const correction=cancelOpeningReceivable(s,{itemId:bogus.id,roundId:rounds[2].id,reason:'存在しない過去未収を登録した'});
 assert.equal(cancelOpeningReceivable(s,{itemId:bogus.id,roundId:rounds[2].id,reason:'存在しない過去未収を登録した'}),correction);
 assert.equal(s.receivableCorrections.length,1);
 assert.equal(s.receivableItems[0],bogus);
 assert.deepEqual(s.collectionEntries[0],old);
 assert.equal(collectionDueItems(s,rounds[1].id,'hori').items.find(x=>x.roundId===rounds[1].id).balance,1170);
 const newCash=receiveCollection(s,{roundId:rounds[1].id,buyerId:'hori',received:1170,itemId:`round:${rounds[1].id}:hori`,requestId:'one-actual-receipt'});
 newCash.date='2026-12-10';
 assert.deepEqual(s.collectionEntries[0],old);
 assert.deepEqual([collectionPosition(s,rounds[1].id,'hori').balance,collectionPosition(s,rounds[2].id,'hori').balance],[0,380]);
 assert.equal(s.collectionEntries.reduce((n,x)=>n+x.received,0),2240);
 assert.equal(s.receivableItems.length,1);
 assert.throws(()=>receiveCollection(s,{roundId:rounds[1].id,buyerId:'hori',received:1170,itemId:`round:${rounds[1].id}:hori`,requestId:'one-actual-receipt'}),/保存済み/);
 validate(s);
});

test('訂正対象と現金充当を検査し、DB再読込後も原本・訂正履歴・金額が保たれる',async()=>{
 const db=new PGlite();
 try{
  await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;");
  const folder=new URL('../supabase/migrations/',import.meta.url);
  for(const f of (await fs.readdir(folder)).filter(x=>x.endsWith('.sql')).sort())await db.exec(await fs.readFile(new URL(f,folder),'utf8'));
  const {s,rounds,bogus}=caseState();
  cancelOpeningReceivable(s,{itemId:bogus.id,roundId:rounds[2].id,reason:'誤った前回不足分'});
  const e=receiveCollection(s,{roundId:rounds[1].id,buyerId:'hori',received:1170,itemId:`round:${rounds[1].id}:hori`,requestId:'one-actual-receipt'});e.date='2026-12-10';
  await db.query('select public.wappan_validate($1)',[s]);
  const restored=(await db.query('select $1::jsonb data',[s])).rows[0].data;
  assert.equal(collectionPosition(restored,rounds[2].id,'hori').balance,380);
  for(const alter of [x=>x.receivableCorrections.push({...x.receivableCorrections[0],id:'duplicate'}),x=>x.receivableCorrections[0].amount=51,x=>x.receivableCorrections[0].targetId='unknown']){
   const bad=structuredClone(restored);alter(bad);assert.throws(()=>validate(bad));await assert.rejects(()=>db.query('select public.wappan_validate($1)',[bad]));
  }
  const allocated=structuredClone(restored);(allocated.collectionAllocations??=[]).push({id:'allocation',entryId:'old-cash',roundId:rounds[0].id,buyerId:'hori',parts:[{itemId:bogus.id,amount:50},{itemId:`round:${rounds[0].id}:hori`,amount:1020}]});
  assert.throws(()=>validate(allocated));await assert.rejects(()=>db.query('select public.wappan_validate($1)',[allocated]));
 }finally{await db.close();}
});
