import {test,expect} from '@playwright/test';
import {backend,login,preparedState} from './workflow-helpers.js';
import {newRound} from '../../src/domain.js';
import {upgrade} from '../../src/commerce.js';

function fixture(delivered=false){
 const s=preparedState();
 s.products.push(
  {id:'fake-old',name:'架空パン(涼) 1個',mode:'auto',gross:189,cost:145,category:'パン',active:true},
  {id:'fake-new',name:'架空パン 1個',mode:'auto',gross:219,cost:173,category:'パン',active:true},
  {id:'fake-distinct',name:'架空パン 2個',mode:'auto',gross:399,cost:300,category:'パン',active:true});
 s.productImportHistory=[{id:'fictional-sheet',month:'2026-11',products:[{name:'架空パン 1個',gross:219,price:210}]}];
 const r=newRound(s,'2026-11-27');s.rounds.push(r);
 s.buyers=[{id:'a',name:'購入者A',active:true,fixed:[]},{id:'b',name:'購入者B',active:true,fixed:[]}];
 r.orders={a:{name:'購入者A',quantities:{'fake-old':1}},b:{name:'購入者B',quantities:{'fake-new':2}}};
 r.planned=structuredClone(r.orders);r.status=delivered?'納品済み':'注文確定';r.shortageConfirmation='none';r.shortageReviewComplete=true;
 if(delivered)r.invoice=500;
 return {state:s,revision:0};
}
async function openReview(page,context,shared){
 await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
 await page.locator('.stage-2 > .stage-trigger').click();
 await page.getByRole('button',{name:'確定後の訂正内容を確認 ›'}).click();
 return page.getByRole('dialog',{name:'確定後の訂正内容（確認のみ）'});
}
test('確定後の訂正候補：発注画面から確認、3幅、異規格拒否、価格差額、保存なし',async({page,context,browserName})=>{
 const shared=fixture(),before=structuredClone(shared.state);
 const modal=await openReview(page,context,shared);
 await expect(modal.getByRole('button',{name:'訂正内容を確認'})).toBeDisabled();
 await modal.getByLabel('旧商品',{exact:true}).selectOption('fake-old');
 await modal.getByLabel('集約先の商品').selectOption('fake-distinct');
 await modal.getByLabel('発注時に表示する商品名').fill('架空パン');
 await modal.getByLabel('同一商品と確認した根拠').fill('架空の商品表と納品書の確認');
 await modal.getByRole('button',{name:'訂正内容を確認'}).click();
 await expect(modal.getByRole('alert')).toContainText('販売単位');
 await modal.getByLabel('集約先の商品').selectOption('fake-new');
 await modal.getByRole('button',{name:'訂正内容を確認'}).click();
 await expect(modal.getByRole('region',{name:'訂正の確認結果'})).toContainText('数量不変');
 await expect(modal.getByText('販売単価の差額合計：0円。',{exact:false})).toBeVisible();
 await modal.getByLabel('当月商品表の価格も訂正する').check();
 await expect(modal.getByRole('region',{name:'訂正の確認結果'})).toHaveCount(0);
 await modal.getByRole('button',{name:'訂正内容を確認'}).click();
 await expect(modal.getByText('販売単価の差額合計：30円。',{exact:false})).toBeVisible();
 await expect(modal.getByText('保存機能は未接続です。')).toBeVisible();
 for(const width of [320,375,430]){
  await page.setViewportSize({width,height:812});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await modal.screenshot({path:`design-review/confirmed-correction-${browserName}-${width}.png`});
 }
 page.once('dialog',d=>d.accept());
 await modal.getByRole('button',{name:'閉じる',exact:true}).click();
 await expect(modal).toHaveCount(0);
 expect(shared.revision).toBe(0);
 expect(shared.state).toEqual(before);
});
test('確定後の訂正候補：納品後の限定訂正は確認画面でも禁止',async({page,context,browserName})=>{
 const shared=fixture(true),before=structuredClone(shared.state);
 const modal=await openReview(page,context,shared);
 await expect(modal.getByRole('status')).toContainText('注文確定・納品未処理の段階ではありません');
 await expect(modal.getByRole('button',{name:'訂正内容を確認'})).toHaveCount(0);
 await modal.getByRole('button',{name:'閉じる',exact:true}).click();
 expect(shared.revision).toBe(0);expect(shared.state).toEqual(before);
});

test('隔離：通常発注画面から訂正理由・DB保存・応答喪失・再読込・履歴を確認する',async({page,context})=>{
 const {PGlite}=await import('@electric-sql/pglite'),fs=await import('node:fs/promises');
 const db=new PGlite(),shared=fixture();
 const before=upgrade(structuredClone(shared.state));shared.state=structuredClone(before);
 try{
  await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key,email text unique);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
  const folder=new URL('../../supabase/migrations/',import.meta.url);
  for(const f of (await fs.readdir(folder)).filter(f=>f.endsWith('.sql')).sort())await db.exec(await fs.readFile(new URL(f,folder),'utf8'));
  await db.exec(await fs.readFile(new URL('../../supabase/drafts/confirmed-correction-transition.sql',import.meta.url),'utf8'));
  const id='00000000-0000-0000-0000-000000000001';
  await db.exec(`insert into auth.users values('${id}','fixture@example.test');insert into wappan_private.wappan_staff(user_id) values('${id}');set role authenticated;set "request.jwt.claim.sub"='${id}';`);
  await db.query("select public.wappan_save(0,$1,'fixture')",[before]);
  const refresh=async()=>{const row=(await db.query('select data,revision from public.wappan_workspace')).rows[0];shared.state=row.data;shared.revision=row.revision;};
  await refresh();await backend(context,shared);
  let attempts=0;
  await context.route('https://test.supabase.co/rest/v1/rpc/wappan_save',async route=>{
   if(route.request().method()==='OPTIONS')return route.fallback();
   attempts++;const b=route.request().postDataJSON();
   const json=(value,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value),headers:{'access-control-allow-origin':'*'}});
   try{
    const {rows}=await db.query('select public.wappan_save($1,$2,$3) rev',[b.expected_revision,b.payload,b.description]);
    await refresh();
    if(attempts===1)return route.abort('failed'); // commit, then lose acknowledgement
    return json(rows[0].rev);
   }catch(e){return json({code:e.code||'P0001',message:e.message},409);}
  });
  await login(page,'/?isolated-correction-save=1');
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-2 > .stage-trigger').click();
  await page.getByRole('button',{name:'確定後の訂正内容を確認 ›'}).click();
  const modal=page.getByRole('dialog',{name:'隔離：確定後の訂正'});
  await modal.getByLabel('旧商品',{exact:true}).selectOption('fake-old');
  await modal.getByLabel('集約先の商品').selectOption('fake-new');
  await modal.getByLabel('発注時に表示する商品名').fill('架空パン');
  await modal.getByLabel('同一商品と確認した根拠').fill('架空の商品表と納品書');
  await modal.getByLabel('当月商品表の価格も訂正する').check();
  await modal.getByRole('button',{name:'訂正内容を確認'}).click();
  await expect(modal.getByRole('button',{name:'隔離データに訂正を保存'})).toBeDisabled();
  await modal.getByLabel('訂正理由').fill('架空の当月単価と発注集約の確認');
  await modal.getByRole('button',{name:'隔離データに訂正を保存'}).click();
  await expect(modal.getByRole('status')).toContainText('訂正を保存し、再読込で確認しました。',{timeout:30000});
  expect(shared.revision).toBe(2);
  const r=shared.state.rounds[0],original=before.rounds[0];
  expect(r.confirmedCorrections).toHaveLength(1);expect(r.priceCorrections).toHaveLength(1);
  expect(r.orders).toEqual(original.orders);expect(r.planned).toEqual(original.planned);
  expect(r.products.find(p=>p.id==='fake-old').price).toBe(210);
  expect(r.products.find(p=>p.id==='fake-old').cost).toBe(145);
  const history=(await db.query('select data from public.wappan_revisions order by revision')).rows;
  expect(history).toHaveLength(2);
  expect(history[0].data).toEqual(before);
  expect(history[1].data).toEqual(shared.state);
 }finally{await db.close();}
});
