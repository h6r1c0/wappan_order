import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {initialState,newRound,addSale,validate} from '../src/domain.js';
import {upgrade,transferOrderToSales} from '../src/commerce.js';
import {receiveCollection} from '../src/collection-workflow.js';

test('DB: 個人注文から別回の持込販売へ振り替えた保存状態を検証する',async()=>{
  const db=new PGlite();
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key,email text unique);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;`);
  const migrations=new URL('../supabase/migrations/',import.meta.url);
  for(const file of (await fs.readdir(migrations)).filter(f=>f.endsWith('.sql')).sort())
    await db.exec(await fs.readFile(new URL(file,migrations),'utf8'));
  const s=initialState(),from=newRound(s,'2026-05-07'),to=newRound(s,'2026-05-21');
  s.rounds.push(from,to);from.status='納品済み';from.shortageConfirmation='none';from.invoice=200;
  Object.assign(from.products.find(p=>p.id==='galette'),{price:420,cost:120});
  from.orders.hori={name:'架空購入者',quantities:{galette:1}};upgrade(s);
  const moved=transferOrderToSales(s,{sourceRoundId:from.id,destinationRoundId:to.id,buyerId:'hori',productId:'galette',qty:1,reason:'受取できないため販売へ'});
  addSale(s,s.stocks.find(x=>x.id===moved.stockId),{date:to.date,qty:1,destinationType:'buyer',paymentStatus:'later',buyerId:'asano',chargeRoundId:to.id});
  receiveCollection(s,{roundId:to.id,buyerId:'asano',received:420});
  validate(s);
  assert.equal((await db.query('select public.wappan_validate($1) as checked',[s])).rows.length,1);
  await db.close();
});
