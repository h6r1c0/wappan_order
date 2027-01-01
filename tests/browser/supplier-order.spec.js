import {test,expect} from '@playwright/test';
import {PDFDocument} from 'pdf-lib';
import fs from 'node:fs/promises';
import {initialState,newRound,today} from '../../src/domain.js';
import {offsetDate} from '../../src/supplier-order.js';

async function setup(page,context,deliveryDate='2026-11-27'){
  const s=initialState();const r=newRound(s,deliveryDate,true);s.rounds.push(r);
  r.orders.hori={name:'ホリ',quantities:{walnut:2}};
  r.products.push({id:'walnut',name:'くるみパン 2個',category:'パン',price:240,cost:180});
  const pdf=await PDFDocument.create(),sheet=pdf.addPage([841.89,595.28]);
  sheet.drawText('supplier test sheet',{x:40,y:550});
  s.supplierTemplates=[{id:'template',name:'11月注文書.pdf',kind:'bread',month:'2026-11',pdf:Buffer.from(await pdf.save()).toString('base64'),rows:[{id:'walnut-row',name:'くるみパン 2個',y:383,qtyX:315,kind:'bread-left'}]}];
  const shared={state:s,revision:1};
  await context.route('https://test.supabase.co/**',async route=>{
    const url=new URL(route.request().url());const json=(data,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify(data)});
    if(route.request().method()==='OPTIONS')return json({});
    if(url.pathname.includes('/auth/v1/token'))return json({access_token:'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0IiwiZXhwIjo0MDAwMDAwMDAwfQ.fake',refresh_token:'fake',expires_in:3600,token_type:'bearer',user:{id:'00000000-0000-0000-0000-000000000001',email:'staff@example.test',aud:'authenticated',role:'authenticated'}});
    if(url.pathname.includes('/rest/v1/wappan_workspace'))return json({data:shared.state,revision:shared.revision,updated_at:new Date().toISOString()});
    if(url.pathname.includes('/rest/v1/rpc/wappan_save')){const body=route.request().postDataJSON();if(body.expected_revision!==shared.revision)return json({code:'40001',message:'CONFLICT'},409);shared.state=body.payload;shared.revision++;return json(shared.revision);}
    return json({});
  });
  await page.goto('/');await page.getByLabel('メールアドレス',{exact:true}).fill('staff@example.test');await page.getByLabel('パスワード',{exact:true}).fill('password123');await page.getByRole('button',{name:'ログイン',exact:true}).click();
  await page.locator('.round-list-item').first().click();return shared;
}
test('園内締切が近い日は、案内文を開かなくても静かな通知が見える',async({page,context})=>{
  await setup(page,context,offsetDate(today(),16));
  await page.locator('.stage-1 > .stage-trigger').click();
  const alert=page.locator('.supplier-guide-due');
  await expect(alert).toContainText('焼き菓子の園内締切');
  await expect(page.locator('.supplier-work')).not.toHaveAttribute('open',/.*/);
});
for(const width of [320,375,430])test(`${width}px：案内文と発注書・ラベル設定を省スペースで操作`,async({page,context})=>{
  await page.setViewportSize({width,height:812});const shared=await setup(page,context);
  await page.locator('.stage-1 > .stage-trigger').click();
  await page.getByText('注文募集の案内文を作る').click();
  await expect(page.getByLabel('LINEへ送る文章')).toHaveValue(/11\/27（金）[\s\S]*11\/11（水）/);
  await expect(page.getByLabel('LINEへ送る文章')).toHaveValue(/花房母/);
  await expect(page.getByLabel('注文の連絡先')).toHaveCount(0);
  await page.getByRole('button',{name:'定型文・基本設定を変更'}).click();
  await page.getByLabel('注文の連絡先',{exact:true}).fill('変更した連絡先');
  await page.getByRole('button',{name:'基本設定を保存'}).click();
  await expect(page.getByLabel('LINEへ送る文章')).toHaveValue(/変更した連絡先/);
  await page.locator('.stage-2 > .stage-trigger').click();
  await expect(page.getByText('今回必要：')).toContainText('1商品');
  await expect(page.locator('.supplier-acceptance-cautions')).toContainText('パンの通常の仕入先期限');
  await page.getByRole('button',{name:'発注書PDFを作成して確認'}).click();
  await expect(page.getByText('発注済みにはまだ記録していません')).toBeVisible();
  expect(shared.state.supplierDispatches).toHaveLength(0);
  await expect(page.locator('.supplier-preview-result a').first()).toHaveAttribute('href',/^blob:/);
  await page.locator('.stage-4 > .stage-trigger').click();
  await expect(page.getByText('担当者名：未設定')).toBeVisible();
  await expect(page.getByLabel('集金袋ラベルの担当者名')).toHaveCount(0);
  await page.locator('.envelope-staff-compact').getByRole('button',{name:'変更'}).click();
  await page.getByLabel('集金袋ラベルの担当者名').fill('検証担当');
  await page.locator('.envelope-staff-editor').getByRole('button',{name:'保存'}).click();
  await expect(page.getByText('担当者名：検証担当')).toBeVisible();
  expect(shared.state.supplierOrderSettings.contact).toBe('変更した連絡先');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/supplier-order-${width}.png`,fullPage:true});
});

test('提供用紙と同じ構造の隔離PDFをブラウザーで読み込み、送付前PDFを作る',async({page,context})=>{
  const shared=await setup(page,context);
  await page.locator('.stage-2 > .stage-trigger').click();
  await page.getByText('今月の注文書PDFを取り込む').click();
  await page.getByLabel('わっぱん提供の注文書PDF').setInputFiles('tests/fixtures/supplier-sheet-synthetic.pdf');
  await expect(page.getByText('1商品行を読み取りました')).toBeVisible();
  await page.getByRole('button',{name:'この用紙を登録'}).click();
  await expect(page.getByLabel('使用するわっぱんの注文書')).toHaveValue(/.+/);
  await page.getByRole('button',{name:'発注書PDFを作成して確認'}).click();
  await expect(page.locator('.supplier-preview-result a').first()).toHaveAttribute('href',/^blob:/);
  expect(shared.state.supplierTemplates).toHaveLength(2);
  expect(shared.state.supplierDispatches).toHaveLength(0);
});

test('WebKit: 発注書の実PDF、保存、共有、プレビューの入口を送付記録なしで確認',async({page,context,browserName})=>{
  test.skip(browserName!=='webkit');
  const shared=await setup(page,context);
  await page.locator('.stage-2 > .stage-trigger').click();
  await page.evaluate(()=>{
    window.__sharedPdf=null;
    Object.defineProperty(navigator,'canShare',{configurable:true,value:({files})=>files?.[0]?.type==='application/pdf'});
    Object.defineProperty(navigator,'share',{configurable:true,value:async({files})=>{
      const file=files[0];window.__sharedPdf={name:file.name,type:file.type,size:file.size};
    }});
  });
  await page.getByRole('button',{name:'発注書PDFを作成して確認'}).click();
  const result=page.locator('.supplier-preview-result');
  await expect(result).toContainText('発注済みにはまだ記録していません');
  const open=result.getByRole('link',{name:'PDFを開く'});
  const save=result.getByRole('link',{name:'PDFを保存'});
  const url=await open.getAttribute('href');
  expect(url).toMatch(/^blob:/);
  await expect(save).toHaveAttribute('download',/発注書\.pdf$/);
  const bytes=Buffer.from(await page.evaluate(async href=>{
    const bytes=new Uint8Array(await (await fetch(href)).arrayBuffer());
    let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(text);
  },url),'base64');
  const pdf=await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getSize()).toMatchObject({width:841.89,height:595.28});
  await fs.writeFile('test-results/webkit-supplier-a4.pdf',bytes);
  const downloadPromise=page.waitForEvent('download');
  await save.click();
  const download=await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/発注書\.pdf$/);
  await result.getByRole('button',{name:'PDFを共有・印刷'}).click();
  expect(await page.evaluate(()=>window.__sharedPdf)).toMatchObject({type:'application/pdf',size:bytes.length});
  // Linux WebKit may download the PDF or leave an about:blank popup while its
  // viewer handles the blob. This proves the entry action, not viewer pixels.
  const openedOrDownloaded=Promise.race([
    page.waitForEvent('popup').then(value=>({kind:'popup',value})),
    page.waitForEvent('download').then(value=>({kind:'download',value})),
  ]);
  await open.click();
  const viewed=await openedOrDownloaded;
  if(viewed.kind==='popup'){
    await viewed.value.close().catch(()=>{});
  }else{
    // Linux WebKit may download a blob opened in a new tab, sometimes without
    // a suggested filename. The explicit Save link above supplies the name.
    const openedBytes=await fs.readFile(await viewed.value.path());
    expect((await PDFDocument.load(openedBytes)).getPageCount()).toBe(1);
  }
  expect(shared.state.supplierDispatches).toHaveLength(0);
});

test('WebKit: フォント取得失敗後に発注書を再作成できる',async({page,context,browserName})=>{
  test.skip(browserName!=='webkit');
  const shared=await setup(page,context);
  await page.locator('.stage-2 > .stage-trigger').click();
  await page.route('**/NotoSansJP-Regular.ttf',route=>route.fulfill({status:503,body:'unavailable'}));
  await page.getByRole('button',{name:'発注書PDFを作成して確認'}).click();
  await expect(page.getByText('日本語フォントを取得できません')).toBeVisible();
  await expect(page.locator('.supplier-preview-result')).toHaveCount(0);
  await page.unroute('**/NotoSansJP-Regular.ttf');
  await page.getByRole('button',{name:'発注書PDFを作成して確認'}).click();
  await expect(page.locator('.supplier-preview-result')).toBeVisible();
  expect(shared.state.supplierDispatches).toHaveLength(0);
});

test('園内と仕入先の別々の期限を表示・変更・再読込できる',async({page,context})=>{
  const shared=await setup(page,context);
  await page.locator('.stage-1 > .stage-trigger').click();
  await page.getByText('注文募集の案内文を作る').click();
  await expect(page.locator('.supplier-deadline-short')).toContainText('焼き菓子 11/13（金） ／ パン 11/20（金）');
  await page.locator('.supplier-deadline-short').getByRole('button',{name:'変更'}).click();
  await expect(page.getByLabel('わっぱんへの焼き菓子発注期限')).toHaveValue('2026-11-13');
  await expect(page.getByLabel('わっぱんへのパン発注期限')).toHaveValue('2026-11-20');
  await page.getByLabel('わっぱんへのパン発注期限').fill('2026-11-19');
  await page.getByRole('button',{name:'締切を保存'}).click();
  expect(shared.state.rounds[0].orderDeadlines.supplierBread).toBe('2026-11-19');
  await page.reload();
  await page.locator('.round-list-item').first().click();
  await page.locator('.stage-1 > .stage-trigger').click();
  await page.getByText('注文募集の案内文を作る').click();
  await expect(page.locator('.supplier-deadline-short')).toContainText('焼き菓子 11/13（金） ／ パン 11/19（木）');
});

test('定型文を一度保存し、今回だけ再利用・編集しても送付履歴を作らない',async({page,context})=>{
 const shared=await setup(page,context);await page.locator('.stage-2 > .stage-trigger').click();
 await page.getByLabel('今回だけの連絡事項（任意）').fill('検証用の連絡');
 await page.getByText('定型文・過去の連絡事項を利用',{exact:true}).click();
 await page.getByRole('button',{name:'今回の文章を定型文として保存'}).click();
 await page.getByLabel('定型文の名前').fill('検証用');
 await page.getByRole('button',{name:'定型文を保存',exact:true}).click();
 await expect(page.getByText('定型文を保存しました',{exact:true})).toBeVisible();
 await page.getByLabel('今回だけの連絡事項（任意）').fill('');
 await page.getByRole('button',{name:'今回の文章に追加',exact:true}).click();
 await expect(page.getByLabel('今回だけの連絡事項（任意）')).toHaveValue('検証用の連絡');
 await page.getByLabel('今回だけの連絡事項（任意）').fill('今回だけ変更');
 await page.getByRole('button',{name:'発注書PDFを作成して確認'}).click();
 await expect(page.getByText('発注済みにはまだ記録していません')).toBeVisible();
 expect(shared.state.supplierMessagePresets[0].text).toBe('検証用の連絡');
 expect(shared.state.supplierDispatches).toHaveLength(0);
});
