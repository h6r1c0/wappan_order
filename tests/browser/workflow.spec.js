import {confirmBilling,billingAudit,receiveCollection} from '../../src/collection-workflow.js';
import {PDFDocument} from 'pdf-lib';
import {installPreviewProbe,openPdf,pdfBytes} from './print-preview-helpers.js';
import { test, expect } from "@playwright/test";
import { addSale, collections, initialState, newRound, report, stockRemaining, transfer, validate } from "../../src/domain.js";
import { setSalesOrderQuantities, salesOrderQuantities, snackOrderQuantities, upgrade } from "../../src/commerce.js";
import { saveOtherSale } from "../../src/other-sales.js";
import {saveSnackSection} from '../../src/snack-billing.js';
import {transferStockToSnack} from '../../src/snack-transfer.js';
import {transferEditingFixture} from '../fixtures/transfer-editing.js';
import {moveStock} from '../../src/commerce.js';
import * as XLSX from "xlsx";
import fs from "node:fs/promises";
async function qaFont(page) {
  if (process.env.QA_FONT_DIR) {
    await page.route('https://qa-fonts.test/**', async route => {
      const name=new URL(route.request().url()).pathname.split('/').pop();
      await route.fulfill({contentType:'font/woff2',body:await fs.readFile(process.env.QA_FONT_DIR+'/files/'+name),headers:{'access-control-allow-origin':'*'}});
    });
    const css=(await Promise.all([400,500,600,700].map(weight =>
      fs.readFile(process.env.QA_FONT_DIR+`/${weight}.css`,'utf8'))))
      .join('\n').replaceAll('./files/','https://qa-fonts.test/files/');
    await page.addStyleTag({content:css+"\n* { font-family: 'Noto Sans JP', sans-serif !important; }"});
    await page.evaluate(()=>document.fonts.ready);
  }
  if (process.env.QA_FONT_CSS) {
    await page.addStyleTag({
      content: await fs.readFile(process.env.QA_FONT_CSS, "utf8"),
    });
    await page.evaluate(() => document.fonts.ready);
  }
}
async function backend(context, shared) {
  await context.route("https://test.supabase.co/**", async (route) => {
    const url = new URL(route.request().url()),
      method = route.request().method();
    const json = (body, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
        headers: { "access-control-allow-origin": "*" },
      });
    if (method === "OPTIONS") return json({});
    if (url.pathname.includes("/auth/v1/token")) {
      shared.authBody = route.request().postData();
      return json({
        access_token:
          "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0IiwiZXhwIjo0MDAwMDAwMDAwfQ.fake",
        refresh_token: "fake-refresh",
        expires_in: 3600,
        token_type: "bearer",
        user: {
          id: "00000000-0000-0000-0000-000000000001",
          email: "staff@example.test",
          aud: "authenticated",
          role: "authenticated",
        },
      });
    }
    if (url.pathname.includes("/auth/v1/logout")) return json({});
    if (url.pathname.includes("/rest/v1/wappan_workspace"))
      return json({
        data: shared.state,
        revision: shared.revision,
        updated_at: new Date().toISOString(),
      });
    if (url.pathname.includes("/rest/v1/rpc/wappan_save")) {
      const b = route.request().postDataJSON();
      if(shared.saveMode==='reject-once'){
        shared.saveMode='';
        return json({code:'42702',message:'column reference y is ambiguous'},400);
      }
      if (b.expected_revision !== shared.revision)
        return json({ code: "40001", message: "CONFLICT" }, 409);
      try {
        validate(b.payload);
        shared.state = b.payload;
        shared.revision++;
        if(shared.saveMode==='lost-once'){
          shared.saveMode='';
          return json({code:'PGRST500',message:'response lost after commit'},502);
        }
        return json(shared.revision);
      } catch (e) {
        return json({ message: e.message }, 400);
      }
    }
    if(url.pathname.includes('/rest/v1/rpc/wappan_round_activity'))
      return json(shared.activity||[]);
    if (url.pathname.includes('/rest/v1/rpc/wappan_admin_list'))
      return shared.staff?.[0]?.role==='admin' ? json(shared.staff) : json({code:'42501',message:'FORBIDDEN'},403);
    if (url.pathname.includes('/rest/v1/rpc/wappan_admin_change')) {
      if (!shared.staff) return json({code:'42501',message:'FORBIDDEN'},403);
      const {action_arg,target_arg}=route.request().postDataJSON();
      const target=shared.staff.find(x=>x.id===target_arg);
      if(action_arg==='disable' && target.role==='admin' && shared.staff.filter(x=>x.active&&x.role==='admin').length===1)
        return json({code:'P0001',message:'LAST_ADMIN'},400);
      if(action_arg==='transfer') { target.role='admin'; shared.staff[0].role='staff'; }
      if(action_arg==='disable')target.active=false;
      return json('ok');
    }
    if (url.pathname.includes('/functions/v1/staff-invite')) {
      if (!shared.staff) return json({error:'管理者のみ操作できます'},403);
      const email=route.request().postDataJSON().email;
      shared.staff.push({id:'00000000-0000-0000-0000-000000000002',email,role:'staff',active:true});
      return json({result:'added'});
    }
    return json({});
  });
}
async function login(page) {
  await page.clock.setFixedTime(new Date('2026-09-15T03:00:00Z'));
  await page.goto("/");
  await qaFont(page);
  await page
    .getByLabel("メールアドレス", { exact: true })
    .fill("staff@example.test");
  await page
    .getByLabel("パスワード", { exact: true })
    .fill("test-password-123");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(
    page.getByRole("button", { name: '注文回を作成' }),
  ).toBeVisible();
}
async function nav(page, name) {
  await page
    .getByRole("navigation")
    .getByRole("button", { name, exact: true })
    .click();
}
async function closeToast(page) {
  const b = page.getByRole("button", { name: "お知らせを閉じる" });
  if (await b.count()) await b.click();
}

async function openRound(page, date = '2026-09-11') {
  await page.getByRole('button', {name:'注文回を作成'}).click();
  await page.getByLabel('納品予定日').fill(date);
  await page.getByRole('button', {name:'この納品日で注文を始める'}).click();
}
function preparedState() {
  const state=initialState();
  state.products.forEach(p=>{if(p.manual==null)p.gross=394;});
  state.productImports.push('2026-09');
  return state;
}
async function snackStep(page,name){
  const summary=page.locator('.snack-work-step > summary').filter({hasText:name}).first();
  if(await summary.count() && await summary.locator('..').getAttribute('open')===null)await summary.click();
}
async function setQty(page, name, value) {
  if(name.includes(' 財政分'))await snackStep(page,'財政請求');
  if(name.includes(' 共通単価の対象数'))await snackStep(page,'共通単価請求');
  if(name.includes(' 販売用振替の保存済み数量を訂正'))await snackStep(page,'販売用へ振替');
  if (!await page.getByLabel(`${name} 直接入力`,{exact:true}).count()) await page.getByRole('button', {name:new RegExp(`^${name} [0-9]+、直接入力する$`)}).click();
  await page.getByLabel(`${name} 直接入力`).fill(String(value));
}
async function openAfter(page, name) {
  await page.locator('.stage-3 > .stage-trigger').click();
  if(await page.getByRole('button',{name:'欠品なしを確認'}).count())
    await page.getByRole('button',{name:'欠品なしを確認'}).click();
  await page.locator('.after-work').filter({has:page.locator('summary', {hasText:name})}).locator('summary').first().click();
}

test('ログインの主従と入力欄をスマホ幅で確認する', async ({page,context}) => {
  await backend(context,{state:preparedState(),revision:0});
  await page.goto('/'); await qaFont(page);
  await expect(page.getByRole('img',{name:'わっぱん'})).toBeVisible();
  await expect(page.getByRole('button',{name:'ログイン',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'パスワードを忘れた方'})).toHaveClass(/login-reset/);
  for (const width of [320,375,430]) {
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/login-${width}.png`});
  }
});

test('ログアウト後、画面に入力された認証情報で再ログインできる', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  await backend(context,shared); page.on('dialog',d=>d.accept());
  await login(page);
  await page.getByRole('button',{name:'ログアウト'}).click();
  await expect(page.getByRole('img',{name:'わっぱん'})).toBeVisible();
  await expect(page.getByLabel('メールアドレス',{exact:true})).toBeVisible();
  // ブラウザの自動入力が React の change を送らない場合を模擬する。
  await page.evaluate(() => {
    document.querySelector('input[name="email"]').value='staff@example.test';
    document.querySelector('input[name="password"]').value='reused-password';
  });
  await page.getByRole('button',{name:'ログイン',exact:true}).click();
  await expect(page.getByRole('button',{name:'注文回を作成'})).toBeVisible();
  expect(shared.authBody).toContain('reused-password');
});

test('設定の係招待と管理者引継ぎ、最後の管理者保護',async({page,context})=>{
  const shared={state:preparedState(),revision:0,staff:[{id:'00000000-0000-0000-0000-000000000001',email:'staff@example.test',role:'admin',active:true}]};
  await backend(context,shared);page.on('dialog',d=>d.accept());await login(page);
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    await nav(page,'設定');
    await page.getByRole('tab',{name:'係・権限',exact:true}).click();
    await expect(page.getByText('staff@example.test')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/settings-${width}.png`});
  }
  await page.getByLabel('係をメールで招待').fill('next@example.test');
  await page.getByRole('button',{name:'招待',exact:true}).click();
  await expect(page.getByText('next@example.test')).toBeVisible();
  await page.getByRole('button',{name:/管理者を引き継ぐ/}).click();
  await expect(page.locator('.staff-settings')).toHaveCount(0);
  expect(shared.staff.find(x=>x.email==='next@example.test').role).toBe('admin');
});

test('業務順: 注文開始、個人・販売・おやつ、発注数とスマホ幅', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  await backend(context,shared); page.on('dialog',d=>d.accept()); await login(page);
  await expect(page.getByRole('button',{name:'注文回を作成'})).toBeVisible();
  await openRound(page);
  await expect(page.locator('.stage-trigger')).toHaveCount(4);
  await expect(page.locator('.stage-number')).toHaveText(['01','02','03','04']);
  await expect(page.locator('.stage-1 .purpose')).toHaveCount(3);
  await expect(page.locator('.stage-2 .stage-content')).toHaveCount(0);
  await page.locator('.stage-1 > .stage-trigger').click();
  await expect(page.locator('.stage-1 .stage-content')).toHaveCount(0);
  await page.locator('.stage-1 > .stage-trigger').click();
  for(const width of [320,375,430]) {
    await page.setViewportSize({width,height:812});
    await page.evaluate(()=>scrollTo(0,0));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/order-start-${width}.png`});
  }
  await page.setViewportSize({width:375,height:812});
  await page.locator('.buyer-index').getByRole('button',{name:'すべて',exact:true}).click();
  await page.getByRole('button',{name:'ホリ',exact:true}).click();
  await expect(page.getByRole('button',{name:/ガレット 数量 2、直接入力する/})).toBeVisible();
  await page.locator('.order-editor .product-add > summary').click();
  await expect(page.getByRole('button',{name:/ガレット 数量 2、直接入力する/})).toBeVisible();
  await page.locator('.order-editor').getByLabel('商品名を検索').fill('黒糖');
  await expect(page.getByRole('button',{name:/黒糖ブレッド 数量 0、直接入力する/})).toBeVisible();
  await page.getByRole('button',{name:'黒糖ブレッド 数量を増やす'}).click();
  await page.getByRole('button',{name:'保存して次の購入者へ'}).click();
  await expect(page.locator('.personal-saved[open]')).toContainText('黒糖ブレッド');
  await expect(page.locator('.personal-saved[open]')).not.toContainText('くるみパン');
  await page.getByRole('button',{name:'販売用',exact:true}).click();
  await page.locator('.stage-1 .order-editor .product-add > summary').click();
  await page.locator('.stage-1 .order-editor').getByRole('button',{name:/^パン/}).click();
  await page.getByRole('button',{name:'くるみパン 数量を増やす'}).click();
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.getByRole('region',{name:'今回の販売用注文'})).toContainText('くるみパン');
  await expect(page.getByRole('region',{name:'今回の販売用注文'})).toContainText('合計 1個');
  await expect(page.getByRole('region',{name:'今回の販売用注文'})).not.toContainText('黒糖ブレッド');
  await expect(page.locator('.stage-1 .order-editor .product-row')).toHaveCount(0);
  await page.getByRole('button',{name:'おやつ用',exact:true}).click();
  await page.locator('.stage-1 .order-editor .product-add > summary').click();
  await page.locator('.stage-1 .order-editor').getByRole('button',{name:/^パン/}).click();
  await page.getByRole('button',{name:'くるみパン 数量を増やす'}).click();
  await page.locator('.stage-1 .order-editor').getByRole('button',{name:'保存',exact:true}).click();
  await page.locator('.stage-2 > .stage-trigger').click();
  await expect(page.locator('.stage-2 > .stage-content')).toBeVisible();
  await expect(page.locator('.stage-1 .purpose')).toHaveCount(0);
  await expect(page.locator('.delivery-total-row').filter({hasText:'くるみパン'})).toContainText('2個');
  await page.evaluate(()=>scrollTo(0,0));
  await page.screenshot({path:'test-results/fax-list.png'});
  await expect(page.locator('.copyable')).toHaveCount(0);
  await page.getByRole('button',{name:'注文確定にする'}).click();
  await page.getByRole('button',{name:'‹ 注文一覧へ'}).click();
  await expect(page.locator('.round-list-item')).toContainText('注文確定');
  for(const width of [320,375,430]) {
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/home-${width}.png`});
  }
  expect(shared.state.rounds[0].orders.hori.quantities.brown).toBe(1);
  expect(shared.state.stocks.some(s=>s.productId==='walnut'&&s.qty===1)).toBe(true);
  expect(shared.state.events[0].lines.some(l=>l.productId==='walnut'&&l.qty===1)).toBe(true);
});

test('納品後: 未確認2個を購入者と名称なし外部へ分割', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-09-11',true); shared.state.rounds.push(r);
  setSalesOrderQuantities(shared.state,r.id,{walnut:2});
  const st=shared.state.stocks.find(s=>s.productId==='walnut');
  addSale(shared.state,st,{date:r.date,qty:2,price:st.price,destinationType:'unknown',paymentStatus:'unconfirmed'});
  await backend(context,shared); await login(page);
  await page.locator('.round-list-item').click();
  await openAfter(page,'販売用の仕分け');
  await page.getByRole('button',{name:'商品から複数人へ割当',exact:true}).click();
  const work=page.locator('.sales-workspace:visible');
  await work.getByRole('button',{name:/くるみパン 未割当 2個/}).click();
  await setQty(work,'くるみパン ホリの数量',1);
  await setQty(work,'支払済・外部販売',1);
  await work.getByRole('button',{name:'この商品の割当をまとめて保存'}).click();
  await expect(work.locator('.product-buyer-assignment')).toContainText('未割当 0個');
  expect(shared.state.sales.reduce((n,s)=>n+s.qty,0)).toBe(2);
  expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='hori').onsite).toBe(st.price);
  for(const width of [320,375,430]) {
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/sale-${width}.png`});
  }
});

test('納品と集金: 欠品修正、納品書総額、通常受取、差額繰越', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-09-11',true); r.orders.hori={name:'ホリ',quantities:{galette:2}};
  r.status='注文確定'; r.planned=structuredClone(r.orders); shared.state.rounds.push(r);
  await backend(context,shared); await login(page); await page.locator('.round-list-item').click();
  await page.locator('.stage-3 > .stage-trigger').click();
  await expect(page.getByRole('heading',{name:'欠品確認'})).toBeVisible();
  await page.getByRole('button',{name:'欠品がある場合 ›'}).click();
  expect(shared.state.rounds[0].shortageConfirmation).toBeFalsy();
  await page.getByRole('button',{name:'欠品ありとして明細へ進む'}).click();
  await page.getByLabel('欠品商品').selectOption('galette');
  await page.getByLabel('実入荷数').fill('1');
  await setQty(page,'ホリ 実渡し数',1);
  await page.getByRole('button',{name:'配分結果を確認',exact:true}).click();
  await page.getByRole('button',{name:'この配分で確定'}).click();
  expect(shared.state.rounds[0].orders.hori.quantities.galette).toBe(2);
  expect(shared.state.rounds[0].orders.hori.deliveredQuantities.galette).toBe(1);
  await page.getByRole('button',{name:'すべての欠品処理を確認'}).click();
  await page.getByLabel('納品書の税込合計').fill('100');
  await page.locator('.invoice-form').getByRole('button',{name:'保存',exact:true}).click();
  await expect.poll(()=>shared.state.rounds[0].invoice).toBe(100);
  await expect.poll(()=>shared.state.rounds[0].status).toBe('納品済み');
  await page.locator('.stage-4 > .stage-trigger').click();
  await expect(page.locator('.collection-list > .collection-entry')).toHaveCount(1);
  for(const width of [320,375,430]) {
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/collection-${width}.png`});
  }
  const person=page.locator('.collection-entry[data-buyer="hori"]');
  await person.locator('.collection-open').click();
  const due=collections(shared.state,'','',r.id,true)[0].total;
  await person.getByLabel('今回新たに受け取った現金',{exact:true}).fill(String(due+10));
  await person.getByLabel('金額が違う理由').selectOption('多く受け取ったので次回へ預かる');
  await person.getByRole('button',{name:'受取額を保存'}).click();
  await expect(person.locator('.collection-amount')).toHaveText('預かり10円');
  await page.locator('.collection-completed summary').click();
  await person.locator('.collection-open').click();
  await person.getByRole('button',{name:'実際に返した分を記録'}).click();
  await person.getByLabel('実際に返した金額',{exact:true}).fill('10');
  await person.getByLabel('この金額を実際に返しました',{exact:true}).check();
  await person.getByRole('button',{name:'実施済みの返金を保存'}).click();
  await expect.poll(()=>shared.state.collectionEntries.length).toBe(2);
  expect(shared.state.collectionEntries[1].received).toBe(-10);
  expect(shared.state.rounds[0].invoice).toBe(100);
});

test('請求漏れ・過去未収を一度の内訳展開で確認し、対象別に受け取る',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push({id:'yogo',name:'余語',active:true,fixed:[]});
  const sep=newRound(shared.state,'2026-09-11');
  sep.orders.hori={name:'堀',quantities:{brown:1,donut:2}};
  sep.products.find(p=>p.id==='donut').price=190;
  shared.state.rounds.push(sep);
  shared.state.receivableItems=[
    {id:'added',kind:'additional',buyerId:'hori',roundId:sep.id,date:sep.date,amount:380,reason:'商品請求漏れ',note:'9/11 ツイストドーナツ 2個入り ×2 請求漏れ'},
    {id:'old',kind:'opening',buyerId:'yogo',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'7/24分 未受取'}
  ];
  const oct=newRound(shared.state,'2026-10-16');shared.state.rounds.push(oct);
  await backend(context,shared);await login(page);
  await page.locator('.round-list-item').filter({hasText:'2026/09/11'}).click();
  await page.locator('.stage-4 > .stage-trigger').click();
  const hori=page.locator('.collection-entry').filter({hasText:'ホリ'});
  await hori.locator('.collection-open').click();
  await expect(hori).toContainText('380円');
  await expect(hori.locator('.collection-totals')).toContainText('今回請求');
  await hori.locator('.collection-totals > details').first().locator(':scope > summary').click();
  await expect(hori.locator('.collection-charge-lines').first()).toContainText('黒糖ブレッド');
  await expect(hori.locator('.collection-charge-lines').first()).toContainText('380円');
  await page.getByRole('button',{name:'‹ 注文一覧へ'}).click();
  await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();
  await page.locator('.stage-4 > .stage-trigger').click();
  await expect(page.locator('.collection-entry').filter({hasText:'余語'}).locator('.collection-amount')).toHaveText('1,670円');
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  const yogo=page.locator('.collection-entry').filter({hasText:'余語'});
  await yogo.getByRole('button',{name:'未収分受取'}).click();
  expect(collections(shared.state,'','',oct.id).length).toBe(0);
  await expect.poll(()=>shared.state.collectionEntries.at(-1)?.received).toBe(1670);
});

test('10月初回のExcel準備と同月再利用、LINE候補、固定注文追加',async({page,context})=>{
  const shared={state:initialState(),revision:0}; await backend(context,shared); await login(page);
  await openRound(page,'2026-10-16');
  await expect(page.getByRole('button',{name:'10月の商品表を取り込む'})).toBeVisible();
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['商品名','税込価格'],['10月限定パン',324]]),'10月');
  await page.getByRole('button',{name:'10月の商品表を取り込む'}).click();
  await page.getByLabel('商品表ファイルを選ぶ').setInputFiles({name:'oct.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
  await page.getByRole('button',{name:'読み取って確認へ'}).click();
  await page.getByLabel('商品区分',{exact:true}).selectOption('once');
  await page.getByRole('button',{name:'確認した商品を登録'}).click();
  await expect(page.getByRole('button',{name:'Excelを追加・再取込'})).toBeVisible();
  await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
  await page.getByRole('textbox',{name:'注文内容',exact:true}).fill('ホリ\n黒糖ブレッド 1');
  await page.getByRole('button',{name:'取込内容を確認'}).click();
  await expect(page.getByRole('dialog').getByText('個人注文・ホリ')).toBeVisible();
  await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
  page.once('dialog',d=>d.accept());
  await page.getByRole('dialog').getByRole('button',{name:'閉じる',exact:true}).click();
  await page.getByRole('button',{name:'‹ 注文一覧へ'}).click();
  await openRound(page,'2026-10-30');
  await expect(page.getByRole('button',{name:'Excelを追加・再取込'})).toBeVisible();
  await expect(page.getByRole('button',{name:'10月の商品表を取り込む'})).toHaveCount(0);
  await nav(page,'設定');
  await page.getByRole('button',{name:'購入者',exact:true}).click();
  await page.getByRole('button',{name:/ホリ.*固定注文/}).click();
  await expect(page.getByRole('dialog').locator('.product-row')).toHaveCount(2);
  await page.getByText('＋ 固定注文を追加').click();
  await page.getByLabel('商品名を検索').fill('黒糖');
  await page.getByRole('dialog').getByRole('button',{name:/黒糖ブレッド/}).click();
  await expect(page.getByRole('dialog').locator('.product-row')).toHaveCount(3);
  await closeToast(page);
  await page.getByRole('button',{name:'購入者・固定注文を保存'}).click();
  expect(shared.state.buyers.find(b=>b.id==='hori').fixed).toHaveLength(3);
});

test('パンの後に菓子を追加・再取込し、先行商品と過去請求・現金を保持する',async({page,context})=>{
  const state=initialState(),old=newRound(state,'2026-09-11');state.rounds.push(old);
  old.orders.hori={name:'検証用',quantities:{brown:1}};
  confirmBilling(state,old.id,'hori',430);
  const receipt=receiveCollection(state,{roundId:old.id,buyerId:'hori',received:430,reason:'全額受取'});
  const round=newRound(state,'2026-11-27',false,true);state.rounds.push(round);
  const original={old:structuredClone(old),receipt:structuredClone(receipt),review:structuredClone(state.billingReviews[0])};
  const shared={state,revision:0};await backend(context,shared);await login(page);
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-1 > .stage-trigger').click();
  const workbook=(title,products)=>{
    const book=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([[title],['商品名','税込価格'],...products]),'商品表');
    return {name:'商品表.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})};
  };
  const importSheet=async(file,initial=false)=>{
    await page.getByRole('button',{name:initial?'11月の商品表を取り込む':'Excelを追加・再取込'}).click();
    await page.getByLabel('商品表ファイルを選ぶ').setInputFiles(file);
    await expect(page.getByRole('button',{name:'確認した商品を登録'})).toBeVisible();
    await page.getByRole('button',{name:'確認した商品を登録'}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await importSheet(workbook('わっぱん注文書 2026年11月お届け',[
    ['黒糖ブレッド',450],['ミルクスティックパン',290],
  ]),true);
  const bread=shared.state.products.find(p=>p.id==='brown');
  expect(bread.gross).toBe(450);
  const afterBread=structuredClone(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='brown'));
  await expect(page.getByRole('button',{name:'Excelを追加・再取込'})).toBeVisible();
  await importSheet(workbook('わっぱん冬期定番菓子注文書',[
    ['ガレット',475],['スコーン 1個入り',220],['スコーン 2個入り',394],
  ]));
  const products=shared.state.products;
  expect(products.find(p=>p.id==='brown').gross).toBe(450);
  expect(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='brown')).toEqual(afterBread);
  expect(products.find(p=>p.id==='galette').gross).toBe(475);
  expect(products.filter(p=>p.name.startsWith('スコーン'))).toHaveLength(2);
  const variants=products.filter(p=>p.name.startsWith('スコーン')).map(p=>p.id);
  expect(new Set(variants).size).toBe(2);
  const current=shared.state.rounds.find(r=>r.id===round.id);
  current.orders.hori={name:'検証用',quantities:{galette:1}};
  const confirmedPrice=structuredClone(current.products.find(p=>p.id==='galette'));
  expect(confirmedPrice.price).toBe(470);
  const currentReview=structuredClone(confirmBilling(shared.state,round.id,'hori',confirmedPrice.price));
  await page.reload();
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-1 > .stage-trigger').click();
  await importSheet(workbook('わっぱん冬期定番菓子注文書',[
    ['ガレット',490],['ガレット',490],['スコーン 1個入り',220],['スコーン 2個入り',394],
  ]));
  expect(shared.state.products.filter(p=>p.id==='galette')).toHaveLength(1);
  expect(shared.state.products.find(p=>p.id==='galette').gross).toBe(490);
  expect(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='galette')).toEqual(confirmedPrice);
  expect(shared.state.billingReviews.find(x=>x.id===currentReview.id)).toEqual(currentReview);
  expect(shared.state.products.find(p=>p.id==='brown').gross).toBe(450);
  expect(shared.state.products.filter(p=>variants.includes(p.id)).map(p=>p.name)).toEqual(['スコーン','スコーン 2個']);
  expect(shared.state.products.filter(p=>variants.includes(p.id)).map(p=>p.sourceName)).toEqual(['スコーン 1個入り','スコーン 2個入り']);
  expect(shared.state.rounds.find(r=>r.id===old.id)).toEqual(original.old);
  expect(shared.state.collectionEntries.find(x=>x.id===receipt.id)).toEqual(original.receipt);
  expect(shared.state.billingReviews[0]).toEqual(original.review);
  expect(collections(shared.state,'','',old.id).find(x=>x.id==='hori').total).toBe(430);
  await page.reload();
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-1 > .stage-trigger').click();
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    await expect(page.getByRole('button',{name:'Excelを追加・再取込'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/excel-repeat-${width}.png`,fullPage:true});
  }
  await page.getByRole('button',{name:'Excelを追加・再取込'}).click();
  await expect(page.getByLabel('商品表ファイルを選ぶ')).toBeVisible();
  expect(shared.state.productImportHistory.filter(x=>x.month==='2026-11')).toHaveLength(3);
});

test('内容量が加わった取込済み商品を固定・通常注文へまとめて反映し再読込できる',async({page,context})=>{
  const state=initialState();
  state.buyers=[{id:'fixed',name:'固定の架空購入者',active:true,fixed:[{productId:'galette',qty:2}]},
    {id:'ordinary',name:'通常の架空購入者',active:true,fixed:[]}];
  const original=state.products.find(p=>p.id==='galette');
  Object.assign(original,{name:'架空菓子',gross:403,manual:null,mode:'auto',lifecycle:'staple'});
  const round=newRound(state,'2026-11-27',false,true);state.rounds.push(round);
  round.orders.ordinary={name:'通常の架空購入者',quantities:{galette:1}};
  const shared={state,revision:0};await backend(context,shared);await login(page);
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-1 > .stage-trigger').click();
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
    ['わっぱん冬期定番菓子注文書'],['商品名','税込価格'],['架空菓子約20g×4個',587],
  ]),'商品表');
  await page.getByRole('button',{name:'11月の商品表を取り込む'}).click();
  await page.getByLabel('商品表ファイルを選ぶ').setInputFiles({name:'菓子.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
  await page.getByRole('button',{name:'確認した商品を登録'}).click();
  expect(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='galette').price).toBe(400);
  await page.getByRole('button',{name:'Excelを追加・再取込'}).click();
  await expect(page.getByText('取込済み商品を既存の注文へ反映（1件）')).toBeVisible();
  await page.getByText('取込済み商品を既存の注文へ反映（1件）').click();
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await page.getByRole('button',{name:'対応を確認してまとめて反映'}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const saved=shared.state.rounds.find(r=>r.id===round.id);
  expect(saved.products.find(p=>p.id==='galette').price).toBe(580);
  expect(saved.products.find(p=>p.id==='galette').name).toContain('約20g×4個');
  expect(saved.orders.fixed.quantities.galette).toBe(2);
  expect(saved.orders.ordinary.quantities.galette).toBe(1);
  expect(shared.state.products.find(p=>p.id==='galette').gross).toBe(587);
  await page.reload();
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-1 > .stage-trigger').click();
  await expect(page.getByRole('button',{name:'Excelを追加・再取込'})).toBeVisible();
  expect(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='galette').price).toBe(580);
  const reimport=async gross=>{
    const next=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(next,XLSX.utils.aoa_to_sheet([
      ['わっぱん冬期定番菓子注文書'],['商品名','税込価格'],['架空菓子約20g×4個',gross],
    ]),'商品表');
    await page.getByRole('button',{name:'Excelを追加・再取込'}).click();
    await page.getByLabel('商品表ファイルを選ぶ').setInputFiles({name:'菓子.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(next,{type:'buffer',bookType:'xlsx'})});
    await page.getByRole('button',{name:'確認した商品を登録'}).click();
  };
  await reimport(598);
  expect(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='galette').price).toBe(590);
  expect(shared.state.rounds.find(r=>r.id===round.id).orders.fixed.quantities.galette).toBe(2);
  const review=structuredClone(confirmBilling(shared.state,round.id,'fixed',1180));
  await page.reload();
  await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
  await page.locator('.stage-1 > .stage-trigger').click();
  await reimport(612);
  expect(shared.state.products.find(p=>p.id==='galette').gross).toBe(612);
  expect(shared.state.rounds.find(r=>r.id===round.id).products.find(p=>p.id==='galette').price).toBe(590);
  expect(shared.state.billingReviews.find(x=>x.id===review.id)).toEqual(review);
});

test('提供された11月PDFの商品表をiPhone幅で確認まで読み取る',async({page,context})=>{
  test.skip(!process.env.WAPPAN_REFERENCE_DIR,'実物PDFが利用できる環境で実行');
  const shared={state:initialState(),revision:0}; await backend(context,shared); await login(page);
  await openRound(page,'2026-11-27');
  await page.getByRole('button',{name:'11月の商品表を取り込む'}).click();
  const files=await fs.readdir(process.env.WAPPAN_REFERENCE_DIR);
  for(const [pattern,expected,price] of [[/^26-11.*xlsx\.pdf$/u,'くるみパン2個','432'],[/^26年冬期.*xlsx\.pdf$/u,'ガレット約20g×4個','637']]){
    const filename=files.find(f=>pattern.test(f)); expect(filename).toBeTruthy();
    const buffer=await fs.readFile(`${process.env.WAPPAN_REFERENCE_DIR}/${filename}`);
    await page.getByLabel('商品表ファイルを選ぶ').setInputFiles({name:filename.replace(/\.pdf$/,''),mimeType:'application/pdf',buffer});
    await expect(page.getByText(expected,{exact:false}).first()).toBeVisible();
    await expect(page.getByText(new RegExp(price)).first()).toBeVisible();
  }
  expect(shared.revision).toBe(0);
});

test('未登録の1個入りだけ保留し、再読込後に追加して注文へ反映',async({page,context})=>{
  const shared={state:initialState(),revision:0};await backend(context,shared);await login(page);
  await openRound(page,'2026-10-16');
  await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
  await page.getByRole('textbox',{name:'注文内容',exact:true}).fill('ホリ\n黒糖ブレッド 1\n天然酵母ハイジの白パン・1個入り 16');
  await page.getByRole('button',{name:'取込内容を確認'}).click();
  await expect(page.getByText('保留',{exact:true})).toBeVisible();
  await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
  expect(shared.state.rounds[0].orders.hori.quantities.brown).toBe(1);
  expect(shared.state.rounds[0].pendingImports).toHaveLength(1);
  await page.reload();
  await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();
  await page.getByRole('button',{name:'保留中の注文 1行を確認'}).click();
  await page.getByRole('button',{name:'保留行を確認'}).click();
  await page.getByRole('button',{name:/天然酵母ハイジの白パン.*編集/}).click();
  await page.getByRole('button',{name:'商品表にない販売単位を追加'}).click();
  await expect(page.getByLabel('今回の販売価格（分かる場合）')).toHaveValue('120');
  await page.getByRole('button',{name:'この注文回に商品を追加'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
  expect(shared.state.rounds[0].pendingImports).toHaveLength(0);
  const product=shared.state.products.find(p=>p.name==='天然酵母ハイジの白パン 1個');
  expect(product?.manual).toBe(120);
  expect(shared.state.rounds[0].orders.hori.quantities[product.id]).toBe(16);
});

test('販売先割当: 10個から外部6個、購入者から複数商品をまとめて確定', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-09-11',true);shared.state.rounds.push(r);
  setSalesOrderQuantities(shared.state,r.id,{walnut:10,brown:2});
  const walnut=shared.state.stocks.find(s=>s.productId==='walnut');
  const brown=shared.state.stocks.find(s=>s.productId==='brown');
  addSale(shared.state,walnut,{date:r.date,qty:10,price:walnut.price,destinationType:'unknown',paymentStatus:'unconfirmed'});
  addSale(shared.state,brown,{date:r.date,qty:2,price:brown.price,destinationType:'unknown',paymentStatus:'unconfirmed'});
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await openAfter(page,'販売用の仕分け');
  let work=page.locator('.sales-workspace:visible');
  await work.getByRole('button',{name:'支払済'}).click();
  await setQty(work,'くるみパン 割当数量',6);
  await work.getByRole('button',{name:'選んだ商品をまとめて保存'}).click();
  await page.getByRole('button',{name:'購入者からまとめて割当',exact:true}).click();
  work=page.locator('.sales-workspace:visible');
  await work.getByRole('button',{name:'個人に請求'}).click();
  await work.locator('.buyer-index').getByRole('button',{name:'すべて',exact:true}).click();
  await work.getByRole('button',{name:'ホリ',exact:true}).click();
  await setQty(work,'くるみパン 割当数量',4);await setQty(work,'黒糖ブレッド 割当数量',2);
  await work.getByRole('button',{name:'選んだ商品をまとめて保存'}).click();
  expect(shared.state.sales.filter(x=>x.stockId===walnut.id&&x.destinationType==='unknown')).toHaveLength(0);
  expect(shared.state.sales.filter(x=>x.destinationType==='buyer').reduce((n,s)=>n+s.qty,0)).toBe(6);
});

test('複数端末: 古いrevisionの保存は拒否して最新データを守る', async ({browser}) => {
  const shared={state:initialState(),revision:0};
  const aContext=await browser.newContext(),bContext=await browser.newContext();
  try {
    await backend(aContext,shared);await backend(bContext,shared);
    const a=await aContext.newPage(),b=await bContext.newPage();
    b.on('dialog',d=>d.accept());
    await login(a);await login(b);
    await openRound(a,'2026-09-11');
    await b.getByRole('button',{name:'注文回を作成'}).click();
    await b.getByLabel('納品予定日').fill('2026-09-18');
    await b.getByRole('button',{name:'この納品日で注文を始める'}).click();
    await expect(b.getByRole('alert')).toContainText('共有データが更新されました');
    expect(shared.state.rounds.map(r=>r.date)).toEqual(['2026-09-11']);
    await b.getByRole('button',{name:'お知らせを閉じる'}).click();
    await b.getByRole('dialog').getByRole('button',{name:'閉じる'}).click();
    await b.getByRole('button',{name:'最新を読込'}).click();
    await expect(b.locator('.round-list-item')).toContainText('2026/09/11');
  } finally {await aContext.close();await bContext.close();}
});

test('別回へ個人注文を振り替え、元注文と仕入数を残して販売用在庫へ一度だけ記録する',async({page,context})=>{
  const state=initialState(),source=newRound(state,'2026-05-07',true),destination=newRound(state,'2026-05-21',true);
  state.rounds.push(source,destination);source.status='納品済み';source.shortageConfirmation='none';source.invoice=200;
  Object.assign(source.products.find(p=>p.id==='galette'),{price:420,cost:120});
  source.orders.hori={name:'架空購入者',quantities:{galette:1}};
  upgrade(state);const shared={state,revision:1};await backend(context,shared);await login(page);
  await page.locator('.round-list-item').filter({hasText:'2026/05/07'}).click();
  await page.locator('.stage-trigger').filter({hasText:'注文'}).click();
  await page.getByRole('button',{name:'個人注文',exact:true}).click();
  const saved=page.locator('.personal-saved').first();
  await saved.locator('summary').click();
  await saved.getByRole('button',{name:'販売用へ振替 ›'}).click();
  const modal=page.getByRole('dialog');
  await modal.getByLabel('振替先の注文回').selectOption(destination.id);
  await modal.getByLabel('振替理由').fill('園内販売へ');
  await modal.getByRole('button',{name:'振替を保存'}).click();
  await expect(modal).toHaveCount(0);
  expect(shared.state.orderTransfers).toHaveLength(1);
  expect(shared.state.rounds.find(r=>r.id===source.id).orders.hori.quantities.galette).toBe(1);
  expect(shared.state.rounds.find(r=>r.id===source.id).orders.hori.transferredQuantities.galette).toBe(1);
  expect(shared.state.rounds.find(r=>r.id===destination.id).stockIds).toHaveLength(0);
  await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/05/07'}).click();
  await page.locator('.stage-trigger').filter({hasText:'注文'}).click();
  await page.getByRole('button',{name:'個人注文',exact:true}).click();
  await page.locator('.personal-saved').first().locator('summary').click();
  await expect(page.getByText('販売用へ振替 1個')).toBeVisible();
});

test('一人の集金中に無関係な保存が入っても未収と今回分を続けて記録し再読込できる',async({page,context})=>{
  const state=initialState();
  const old=newRound(state,'2026-05-07',true),current=newRound(state,'2026-05-21',true);
  for(const [round,amount] of [[old,570],[current,350]]){
    round.collectionLive=true;round.status='納品済み';round.shortageConfirmation='none';
    round.products=[{id:`item-${amount}`,name:'架空商品',price:amount,cost:100,category:'パン'}];
    round.orders.hori={name:'堀',quantities:{[`item-${amount}`]:1}};
    state.rounds.push(round);
  }
  upgrade(state);
  const shared={state,revision:1};await backend(context,shared);await login(page);
  await page.locator('.round-list-item').filter({hasText:'2026/05/21'}).click();
  await page.locator('.stage-4 > .stage-trigger').click();
  const row=page.locator('.collection-entry[data-buyer="hori"]');
  await expect(row.getByRole('button',{name:'未収分受取'})).toBeVisible();
  shared.state=structuredClone(shared.state);shared.state.products[0].name+='（別の作業）';shared.revision++;
  await row.getByRole('button',{name:'未収分受取'}).click();
  await expect.poll(()=>shared.state.collectionEntries.filter(e=>e.buyerId==='hori').length).toBe(1);
  expect(shared.state.collectionEntries.at(-1)).toMatchObject({received:570,itemId:`round:${old.id}:hori`});
  await row.getByRole('button',{name:'全額受取'}).click();
  await expect.poll(()=>shared.state.collectionEntries.filter(e=>e.buyerId==='hori').length).toBe(2);
  expect(shared.state.collectionEntries.at(-1)).toMatchObject({received:350,itemId:`round:${current.id}:hori`});
  expect(shared.state.products[0].name).toContain('別の作業');
  await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/05/21'}).click();
  await page.locator('.stage-4 > .stage-trigger').click();
  await expect(page.locator('.collection-entry[data-buyer="hori"] .collection-open')).toContainText('受取済み');
  expect(shared.state.collectionEntries.filter(e=>e.buyerId==='hori').map(e=>e.received)).toEqual([570,350]);
});

test('スライスは独立商品で選び、販売用の個人注文数を参照する', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  await backend(context,shared); await login(page); await openRound(page);
  await page.locator('.buyer-index').getByRole('button',{name:'すべて',exact:true}).click();
  await page.getByRole('button',{name:'ホリ',exact:true}).click();
  await page.locator('.order-editor .product-add > summary').click();
  await page.locator('.order-editor').getByRole('button',{name:/^パン/}).click();
  await page.getByRole('button',{name:'湯種食パン 数量を増やす'}).click();
  await expect(page.getByLabel('カット',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'保存して次の購入者へ'}).click();
  await expect.poll(()=>shared.state.rounds[0].orders.hori.quantities.bread).toBe(1);
  await page.getByRole('button',{name:'販売用',exact:true}).click();
  await page.getByLabel('個人注文数を表示').first().check();
  await expect(page.getByLabel('個人注文数を表示').last()).toBeChecked();
  await page.locator('.stage-1 .order-editor .product-add > summary').click();
  await page.locator('.stage-1 .order-editor').getByRole('button',{name:/^パン/}).click();
  await expect(page.locator('.product-row').filter({hasText:'湯種食パン'})).toContainText('個人注文 2個'); // 淺野の固定1個＋ホリの追加1個
  await page.getByRole('button',{name:'湯種食パン 数量を増やす'}).click();
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.getByRole('region',{name:'今回の販売用注文'})).not.toContainText('カット');
  expect(shared.state.stocks.find(stock=>stock.productId==='bread'&&stock.cut)).toBeUndefined();
});

test('集計と商品管理: 年度利益はテストを除外、検索はカテゴリ横断', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  const normal=newRound(shared.state,'2026-10-16',false);
  normal.orders.hori={name:'ホリ',quantities:{brown:1}};
  normal.invoice=100;normal.status='精算済み';shared.state.rounds.push(normal);
  const testRound=newRound(shared.state,'2026-09-11',true);
  testRound.orders.hori={name:'ホリ',quantities:{brown:10}};
  testRound.invoice=100;testRound.status='精算済み';shared.state.rounds.push(testRound);
  await backend(context,shared);await login(page);
  await nav(page,'集計');
  await page.getByLabel('対象年度（4月〜翌3月）').selectOption('2026');
  await expect(page.locator('.hero>strong')).toHaveText('330円');
  await page.getByRole('button',{name:'テストを含める'}).click();
  await expect(page.locator('.hero>strong')).toHaveText('4,530円');
  await expect(page.getByText('検証用の表示です。')).toBeVisible();
  expect(testRound.test).toBe(true);
  await page.getByRole('button',{name:'年度実績'}).click();
  await expect(page.locator('.hero>strong')).toHaveText('330円');
  await expect(page.getByText('販売額',{exact:true})).toBeVisible();
  await expect(page.getByText('仕入額',{exact:true})).toBeVisible();
  await nav(page,'設定');
  await page.getByRole('button',{name:'焼き菓子',exact:true}).click();
  await page.getByLabel('商品名を検索').fill('黒糖');
  await expect(page.locator('.master-row').filter({hasText:'黒糖ブレッド'})).toBeVisible();
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
});
test('精算は納品と利益から判定し、操作履歴は控えめに展開して共有する',async({page,context})=>{
 const shared={state:preparedState(),revision:7,activity:[{revision:7,updated_at:'2026-10-24T15:10:46Z',description:'納品・仕入額を保存',actor_account:'staff@example.test'}]};
 const r=newRound(shared.state,'2026-09-11',true);r.orders.hori={name:'ホリ',quantities:{brown:1}};
 r.status='納品済み';r.shortageConfirmation='none';r.invoice=100;shared.state.rounds.push(r);
 await backend(context,shared);await login(page);
 const row=page.locator('.round-list-item').filter({hasText:'2026/09/11'});
 await expect(row.locator('.tag-集金中')).toHaveText('集金中');
 await row.click();
 await expect(page.getByText('集金中',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'精算完了を確認'})).toHaveCount(0);
 await expect(page.getByText('納品・仕入額を保存')).toBeVisible();
 await expect(page.getByText(/ログイン：staff@example.test/)).toBeVisible();
 await expect(page.locator('.round-activity')).toHaveAttribute('open','');
 await page.locator('.round-activity summary').click();
 await expect(page.getByText('納品・仕入額を保存')).toBeHidden();
 for(const width of [320,375,430,1024]){
   await page.setViewportSize({width,height:812});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
 expect(shared.revision).toBe(7);
});

test('未収を残して今回分を終了しても元の請求と現金は変わらず、一覧・詳細で状態が一致する',async({page,context})=>{
 const shared={state:preparedState(),revision:2};
 const r=newRound(shared.state,'2026-09-11',true);r.collectionLive=true;
 r.status='納品済み';r.shortageConfirmation='none';r.invoice=100;
 r.orders.hori={name:'ホリ',quantities:{brown:1}};shared.state.rounds.push(r);
 await backend(context,shared);await login(page);
 const row=page.locator('.round-list-shell').filter({hasText:'2026/09/11'});
 await expect(row.locator('.tag-集金中')).toBeVisible();
 await row.locator('.round-list-menu summary').click();
 await row.getByRole('button',{name:'未収を残して今回分を終了'}).click();
 await expect(page.getByRole('dialog').getByText('今回分の未収：1人 ／ 430円')).toBeVisible();
 await page.getByRole('dialog').getByRole('button',{name:'未収を残して今回分を終了'}).click();
 await expect(row.locator('.tag-完了')).toBeVisible();
 await expect(row.locator('.tag-繰越')).toHaveText('未収繰越あり');
 await page.screenshot({path:'test-results/round-carry-375.png',fullPage:true});
 expect(shared.state.rounds[0].collectionClose).toBeTruthy();
 expect(shared.state.collectionEntries).toHaveLength(0);
 await page.reload();
 await expect(page.locator('.round-list-item').filter({hasText:'2026/09/11'}).locator('.tag-完了')).toBeVisible();
 await page.locator('.round-list-item').filter({hasText:'2026/09/11'}).click();
 await expect(page.locator('.delivery-heading + p .tag-繰越')).toBeVisible();
 for(const width of [320,375,430,1024]){
   await page.setViewportSize({width,height:812});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }
});

test('購入者の読みは表示名を変えず五十音索引と検索に使う', async ({page,context}) => {
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push({id:'special',name:'山﨑',kana:'やまざき',active:true,fixed:[]});
  await backend(context,shared);await login(page);await openRound(page);
  await page.locator('.buyer-index').getByRole('button',{name:'あ',exact:true}).click();
  for(const width of [320,430]){
    await page.setViewportSize({width,height:812});
    const selected=page.locator('.buyer-index button.selected');
    await expect(selected).toHaveText('あ');
    await selected.scrollIntoViewIfNeeded();
    const decoration=await selected.evaluate(el=>({mask:getComputedStyle(el,'::after').maskImage,texture:getComputedStyle(el,'::after').backgroundImage}));
    // Vite inlines the SVG as a data URL; compare it with the established wax edge.
    const existingMask=await page.locator('.stage.active > .stage-trigger').evaluate(el=>getComputedStyle(el,'::after').maskImage);
    expect(decoration.mask).not.toBe('none');
    expect(decoration.mask).toBe(existingMask);
    expect(decoration.texture).toContain('green-deep.png');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/buyer-index-${width}.png`});
  }
  await page.setViewportSize({width:375,height:812});
  await page.locator('.buyer-index').getByRole('button',{name:'や',exact:true}).click();
  await expect(page.getByRole('button',{name:'山﨑',exact:true})).toBeVisible();
  await page.getByPlaceholder('名前を検索').fill('やまざき');
  await expect(page.getByRole('button',{name:'山﨑',exact:true})).toBeVisible();
  await nav(page,'設定');await page.getByRole('button',{name:'購入者',exact:true}).click();
  await page.getByPlaceholder('購入者名を検索').fill('やまざき');
  await expect(page.locator('.master-row').filter({hasText:'山﨑'})).toBeVisible();
  expect(shared.state.buyers.find(x=>x.id==='special').name).toBe('山﨑');
});

test('購入者検索からの追加は氏名を引き継ぎ、読みを修正して注文へ進める',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  await backend(context,shared);await login(page);await openRound(page);
  await page.getByPlaceholder('名前を検索').fill('満保');
  await page.getByRole('button',{name:'＋ 追加'}).click();
  await expect(page.getByLabel('氏名',{exact:true})).toHaveValue('満保');
  await page.getByLabel('よみがな').fill('まんぼ');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.locator('.order-editor h2')).toContainText('満保');
  expect(shared.state.buyers.find(b=>b.name==='満保')?.kana).toBe('まんぼ');
  await mobileShots(page,'new-buyer');
});

test('佐藤の新規登録は別名や非表示重複商品で阻まれず、読みを保持する',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.products.push({...shared.state.products.find(x=>x.id==='bean'),id:'old-bean',active:false,retiredDuplicate:'bean'});
  shared.state.buyers.push({id:'sasaki',name:'佐々木',kana:'ささき',active:true,fixed:[]});
  await backend(context,shared);await login(page);await openRound(page);
  await page.getByPlaceholder('名前を検索').fill('佐藤');
  await page.getByRole('button',{name:'＋ 追加'}).click();
  await expect(page.getByLabel('氏名',{exact:true})).toHaveValue('佐藤');
  await page.getByLabel('よみがな').fill('さとう');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.locator('.order-editor h2')).toContainText('佐藤');
  expect(shared.state.buyers.find(b=>b.name==='佐藤')?.kana).toBe('さとう');
});

test('おやつの職員分と共通単価の家庭請求を確認後に保存し、集金内訳に分けて表示する',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push({id:'sato',name:'佐藤',kana:'さとう',active:true,fixed:[]});
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'event-qa',roundId:r.id,date:r.date,name:'運動会リハ',test:true,entryMode:'round',lines:[
    {id:'bean-qa',productId:'bean',name:'こしあんぱん',qty:4,used:0,cost:130},
    {id:'apple-qa',productId:'apple',name:'りんごデニッシュ',qty:4,used:0,cost:151},
  ]};shared.state.events.push(e);r.eventIds.push(e.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await openAfter(page,'おやつの仕分け');
  await expect(page.locator('.snack-claim').filter({hasText:'財政請求'})).toContainText('未確定');

  await setQty(page,'こしあんぱん 財政分',3);
  await setQty(page,'りんごデニッシュ 財政分',3);
  await page.getByRole('button',{name:'財政分を途中保存'}).click();
  expect(shared.state.events[0].billing).toBeUndefined();
  await snackStep(page,'共通単価請求');await page.getByRole('button',{name:'新しい共通単価を追加'}).click();
  await setQty(page,'こしあんぱん 共通単価の対象数',1);
  await setQty(page,'りんごデニッシュ 共通単価の対象数',1);
  await expect(page.locator('.snack-group').getByLabel('1個の共通単価')).toHaveValue('150');
  await page.locator('.snack-group summary').click();
  await setQty(page,'共通単価 佐藤の数量',2);
  await page.getByRole('button',{name:'共通単価分を途中保存'}).click();
  await mobileShots(page,'snack-billing');
  expect(shared.state.events[0].billing).toBeUndefined();
  await page.getByRole('button',{name:'おやつ請求を確定して集金へ反映'}).click();
  expect(shared.state.events[0].billing.household[0].unitPrice).toBe(150);
  expect(shared.state.events[0].lines.every(l=>l.used===0)).toBe(true);
  await page.locator('.stage-4 > .stage-trigger').click();
  const entry=page.locator('.collection-entry').filter({hasText:'佐藤'});
  await expect(entry).toContainText('300円');
  await entry.locator('.collection-open').click();
  await entry.locator('.collection-totals > details').first().locator(':scope > summary').click();
  await expect(entry.locator('.collection-charge-lines').first()).toContainText('共通単価');
  await expect(entry.locator('.collection-charge-lines').first()).toContainText('300円');
  await mobileShots(page,'snack-collection');
});

test('共通単価グループを複数家庭へ一括割当し、その他の販売を通常商品と分ける',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push(...['佐藤','鈴木'].map((name,i)=>({id:`family${i}`,name,kana:'さとう',active:true,fixed:[]})));
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'group-event',roundId:r.id,date:r.date,name:'運動会リハ',test:true,entryMode:'round',lines:[
    {id:'bean-g',productId:'bean',name:'こしあんぱん',qty:3,used:3,usedConfirmed:true,cost:130},
    {id:'apple-g',productId:'apple',name:'りんごデニッシュ',qty:3,used:3,usedConfirmed:true,cost:151},
  ]};shared.state.events.push(e);r.eventIds.push(e.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await openAfter(page,'おやつの仕分け');

  await setQty(page,'こしあんぱん 財政分',2);
  await setQty(page,'りんごデニッシュ 財政分',2);
  await page.getByRole('button',{name:'財政分を途中保存'}).click();
  await snackStep(page,'共通単価請求');await page.getByRole('button',{name:'新しい共通単価を追加'}).click();
  const group=page.locator('.snack-group');
  await setQty(page,'こしあんぱん 共通単価の対象数',1);
  await setQty(page,'りんごデニッシュ 共通単価の対象数',1);
  await expect(group.getByLabel('1個の共通単価')).toHaveValue('150');
  await group.locator('summary').click();
  await setQty(page,'共通単価 佐藤の数量',1);
  await setQty(page,'共通単価 鈴木の数量',1);
  await expect(group).toContainText('対象 2個　割当済み 2個　未割当 0個');
  await page.getByRole('button',{name:'共通単価分を途中保存'}).click();
  await mobileShots(page,'group-snack');
  expect(shared.state.events[0].billing).toBeUndefined();
  await page.getByRole('button',{name:'おやつ請求を確定して集金へ反映'}).click();
  expect(shared.state.events[0].billing.groups[0].lineIds).toEqual(['bean-g','apple-g']);
  expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='family0').snack).toBe(150);
  await page.locator('.after-work').filter({has:page.locator('summary',{hasText:'販売用の仕分け'})}).locator('summary').first().click();
  await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
  await page.getByLabel('販売商品を絞り込む').getByRole('button',{name:'その他',exact:true}).click();
  await page.locator('.other-sales > summary').click();
  await page.getByRole('button',{name:'＋ 販売を記録'}).click();
  await page.getByLabel('商品名・内容').fill('花房さん提供のレモン');
  await page.getByLabel('販売単価').fill('100');
  await page.getByLabel('現金の受取状況').selectOption('paid');
  await page.locator('.other-sales-form').getByRole('button',{name:'保存',exact:true}).click();
  expect(shared.state.otherSales[0].unitCost).toBe(0);
  expect(shared.state.stocks).toHaveLength(0);
  await page.locator('.other-sales').scrollIntoViewIfNeeded();
  await mobileShots(page,'other-sales');
});

async function mobileShots(page,prefix) {
  await closeToast(page);
  for (const width of [320,375,430]) {
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/${prefix}-${width}.png`});
  }
}
test('販売用残数からおやつへ振り替え、用途と請求先を保存・再読込する',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push({id:'test-family',name:'検証家庭',kana:'けんしょうかてい',active:true,fixed:[]});
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'snack-transfer-ui',roundId:r.id,date:r.date,name:'検証おやつ',test:true,lines:[
    {id:'bean-ui',name:'こしあんぱん',qty:4,used:0,usedConfirmed:true,cost:130},
  ]};shared.state.events.push(e);r.eventIds.push(e.id);
  saveSnackSection(shared.state,e.id,'fiscal',[{lineId:'bean-ui',qty:4}]);
  const st={id:'test-stock',roundId:r.id,date:r.date,name:'検証ゼリー',category:'その他',qty:3,price:270,cost:90,test:true};
  shared.state.stocks.push(st);r.stockIds.push(st.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await openAfter(page,'おやつの仕分け');
  await page.locator('.stock-to-snack > summary').click();
  await page.getByLabel('販売用の商品').selectOption(st.id);
  await page.getByLabel('振替先の用途').selectOption('direct');
  await page.locator('.stock-to-snack').getByLabel('名前を検索').fill('検証家庭');
  await page.locator('.stock-to-snack .buyer').filter({hasText:'検証家庭'}).click();
  await page.locator('.stock-to-snack').getByLabel('請求単価').fill('150');
  await mobileShots(page,'snack-transfer-before-save');
  await page.getByRole('button',{name:'おやつへ振替して保存'}).click();
  expect(stockRemaining(shared.state,st)).toBe(2);
  expect(shared.state.events[0].billing).toBeUndefined();
  await page.reload();await page.locator('.round-list-item').click();
  await openAfter(page,'おやつの仕分け');

  await expect(page.locator('.snack-billing')).toContainText('検証家庭');
  await expect(page.locator('.snack-billing')).toContainText('検証ゼリー');
  await page.getByRole('button',{name:'おやつ請求を確定して集金へ反映'}).click();
  expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='test-family').snack).toBe(150);
  await mobileShots(page,'snack-transfer-confirmed');
});

test('その他販売の既存売上を複数購入者の請求へ割り当てて再読込する',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push(...['検証A','検証B'].map((name,i)=>({id:`other-buyer-${i}`,name,kana:'けんしょう',active:true,fixed:[]})));
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const sale=saveOtherSale(shared.state,{name:'検証果物',date:r.date,qty:8,unitPrice:120,unitCost:0,paymentStatus:'unpaid',test:true});
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await openAfter(page,'販売用の仕分け');
  await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
  await page.getByLabel('販売商品を絞り込む').getByRole('button',{name:'その他',exact:true}).click();
  await expect(page.getByLabel('割当先')).toHaveCount(0);
  await page.getByLabel('商品名を検索').fill('該当なし');
  await expect(page.locator('.other-sale-row')).toHaveCount(0);
  await page.getByLabel('商品名を検索').fill('検証果物');
  await page.getByRole('button',{name:/検証果物 未割当 8個/}).click();
  await setQty(page,'検証果物 検証Aの数量',3);
  await setQty(page,'検証果物 検証Bの数量',5);
  await mobileShots(page,'other-buyers-before-save');
  await page.getByRole('button',{name:'この商品の割当をまとめて保存'}).click();
  expect(shared.state.otherSales[0].allocations).toHaveLength(2);
  expect(report(shared.state,r.date,r.date,2026,{includeTest:true}).rows.find(x=>x.id===sale.id).revenue).toBe(960);
  await page.reload();await page.locator('.round-list-item').click();
  await openAfter(page,'販売用の仕分け');
  await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
  await page.getByLabel('販売商品を絞り込む').getByRole('button',{name:'その他',exact:true}).click();
  await page.locator('.completed-stocks > summary').click();
  await page.locator('.completed-stocks .assignment-product-choice').filter({hasText:'検証果物'}).click();
  await expect(page.locator('.product-buyer-assignment')).toContainText('未割当 0個');
  expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='other-buyer-0').onsite).toBe(360);
  await mobileShots(page,'other-buyers-saved');
});
test('欠品抽選: 未選択ゲート、1人1個を優先、確認後に集金へ反映、連絡文を表示',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers=['渡辺','近藤','堀','浅野'].map((name,i)=>({id:'b'+i,name,kana:['わたなべ','こんどう','ほり','あさの'][i],active:true,fixed:[]}));
  const r=newRound(shared.state,'2026-09-11',true);r.status='注文確定';
  shared.state.buyers.forEach((b,i)=>r.orders[b.id]={name:b.name,quantities:{walnut:[3,2,1,1][i]}});
  r.planned=structuredClone(r.orders);shared.state.rounds.push(r);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await page.locator('.stage-3 > .stage-trigger').click();
  await expect(page.getByLabel('納品書の税込合計')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'欠品なしを確認'})).toBeEnabled();
  await page.getByRole('button',{name:'欠品がある場合 ›'}).click();
  await page.getByRole('button',{name:'欠品ありとして明細へ進む'}).click();
  await page.getByLabel('欠品商品').selectOption('walnut');await page.getByLabel('実入荷数').fill('5');
  await page.getByRole('button',{name:'公平抽選',exact:true}).click();
  await page.getByRole('button',{name:'抽選して結果を確認'}).click();
  await expect(page.getByRole('heading',{name:'配分結果を確認'})).toBeVisible();
  expect(shared.state.rounds[0].shortages).toBeUndefined();
  await mobileShots(page,'shortage-lottery');
  await page.getByRole('button',{name:'この配分で確定'}).click();
  const saved=shared.state.rounds[0];expect(saved.shortages[0].allocations.map(x=>x.delivered).reduce((n,q)=>n+q,0)).toBe(5);
  expect(saved.orders.b2.deliveredQuantities.walnut).toBe(1);expect(saved.orders.b3.deliveredQuantities.walnut).toBe(1);
  expect(saved.orders.b0.quantities.walnut).toBe(3);
  await page.getByText('欠品連絡文',{exact:true}).click();
  await expect(page.locator('.shortage-message textarea').first()).toContainText('集金額から差し引いています');
  await page.getByRole('button',{name:'すべての欠品処理を確認'}).click();
  await page.locator('.stage-4 > .stage-trigger').click();
  expect(collections(shared.state,'','',r.id,true).reduce((n,x)=>n+x.total,0)).toBe(r.products.find(p=>p.id==='walnut').price*5);
  await mobileShots(page,'shortage-collection');
  // 金額・主操作・名前は互いに重ならない。
  const row=page.locator('.collection-entry').first();const name=await row.locator('.collection-buyer-name').boundingBox(),amount=await row.locator('.collection-amount').boundingBox(),pay=await row.locator('.collection-pay').boundingBox();
  expect(name.x+name.width).toBeLessThanOrEqual(amount.x+1);expect(amount.x+amount.width).toBeLessThanOrEqual(pay.x+1);
  await page.locator('.stage-4 > .stage-trigger').click();await expect(page.locator('.stage-4 .stage-content')).toHaveCount(0);
});
test('場所なしセット、既知のおやつ単価・使用数、税込合計の同じ行保存',async({page,context})=>{
  const shared={state:preparedState(),revision:0};const r=newRound(shared.state,'2026-09-11',true);shared.state.rounds.push(r);
  setSalesOrderQuantities(shared.state,r.id,{walnut:3});
  const {setSnackOrderQuantities}=await import('../../src/commerce.js');setSnackOrderQuantities(shared.state,r.id,{walnut:3});r.status='注文確定';
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await page.locator('.stage-3 > .stage-trigger').click();
  await page.getByRole('button',{name:'欠品なしを確認'}).click();
  expect(shared.state.rounds[0].shortageConfirmation).toBe('none');
  await page.locator('.set-preparation > summary').click();
  await page.getByRole('button',{name:'＋ セットを作る'}).click();await page.getByLabel('セット名').fill('おためしセット');await page.getByLabel('1セットの販売価格').fill('300');
  await setQty(page,'くるみパン セット必要数',1);await page.getByRole('button',{name:'セットを保存',exact:true}).click();
  expect(shared.state.markets).toHaveLength(0);expect(shared.state.bundles[0].roundId).toBe(r.id);
  await page.getByRole('button',{name:'販売を記録',exact:true}).click();await page.getByRole('button',{name:'この内容で販売を記録'}).click();
  expect(shared.state.bundleSales[0].marketId).toBe(null);expect(shared.state.bundleSales[0].qty).toBe(1);
  await page.getByLabel('納品書の税込合計').fill('1000');await page.locator('.invoice-input-row').getByRole('button',{name:'保存',exact:true}).click();expect(shared.state.rounds[0].invoice).toBe(1000);
  await mobileShots(page,'delivery');
  await page.locator('.after-work').filter({has:page.locator('summary',{hasText:'おやつの仕分け'})}).locator('summary').first().click();

  await setQty(page,'くるみパン 財政分',2);await page.getByRole('button',{name:'財政分を途中保存'}).click();
  expect(shared.state.events[0].snackDraft.fiscal[0].qty).toBe(2);
  expect(shared.state.events[0].lines[0].used).toBe(0);expect(shared.state.events[0].lines[0].cost).toBe(138);
  await mobileShots(page,'snack');
});

test('11/5レビュー：再指摘のセット、任意販売場所、利益の結果表示を別の階層にする',async({page,context})=>{
  const shared={state:preparedState(),revision:0},r=newRound(shared.state,'2026-10-16',true);
  r.status='注文確定';r.invoice=1000;shared.state.rounds.push(r);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await page.locator('.stage-3 > .stage-trigger').click();
  const order=await page.locator('.stage-3 .stage-content').evaluate(el=>[...el.children].filter(x=>x.matches('.print-prep-actions,.set-preparation,.shortage-check')).map(x=>x.className));
  expect(order).toEqual(['print-prep-actions','set-preparation','shortage-check']);
  await page.locator('.set-preparation > summary').click();await expect(page.getByRole('button',{name:'＋ セットを作る'})).toBeVisible();
  await page.getByRole('button',{name:'欠品なしを確認'}).click();
  await expect(page.locator('.invoice-form')).toContainText('納品書の税込合計');
  await expect(page.locator('.optional-market')).toHaveCount(1);await expect(page.locator('.optional-market.after-work')).toHaveCount(0);
  await expect(page.locator('#sales-after-work .optional-market')).toHaveCount(1);
  await expect(page.locator('.profit-card')).toHaveCount(1);await expect(page.locator('.round-profit')).toHaveCount(0);
  await page.locator('.profit-details > summary').click();await expect(page.locator('.profit-details')).toContainText('売上合計');
  await page.locator('#sales-after-work > summary').click();
  for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await page.locator('.optional-market').scrollIntoViewIfNeeded();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/nov5-layout-${width}.png`});}
});
test('発注前の販売数を一覧上で調整し、工程移動で見出しへ自動スクロールする',async({page,context})=>{
  const shared={state:preparedState(),revision:0};const r=newRound(shared.state,'2026-09-11',true);r.orders.hori={name:'ホリ',quantities:{walnut:2}};shared.state.rounds.push(r);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await page.locator('.stage-2 > .stage-trigger').click();
  await page.getByRole('button',{name:/くるみパンの注文数量を修正/}).click();
  await page.getByLabel('訂正する注文区分').selectOption('sales');
  await page.getByRole('button',{name:'変更後の注文数量を増やす'}).click();
  await expect(page.getByText('発注合計 2 → 3個')).toBeVisible();
  expect(shared.state.stocks.find(s=>s.productId==='walnut')).toBeUndefined();
  await page.locator('.fax-adjust').getByRole('button',{name:'注文数量を保存',exact:true}).click();
  expect(shared.state.stocks.find(s=>s.productId==='walnut').qty).toBe(1);await expect(page.locator('.delivery-total-row').filter({hasText:'くるみパン'})).toContainText('3個');
  await mobileShots(page,'fax-adjust');
  await page.locator('.stage-3 > .stage-trigger').click();await expect(page.locator('.stage-3 > .stage-content').getByText('欠品確認',{exact:true})).toBeVisible();
  await expect.poll(async()=>page.locator('.stage-3 > .stage-trigger').evaluate(e=>e.getBoundingClientRect().top)).toBeLessThan(650);
  await page.locator('.stage-3 > .stage-trigger').click();await expect(page.locator('.stage-3 .stage-content')).toHaveCount(0);
});

test('納品前の販売記録表と個人仕分け表をA4で印刷し、注文データを変えない',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const round=newRound(shared.state,'2026-09-11');shared.state.rounds.push(round);
  setSalesOrderQuantities(shared.state,round.id,{milk:1,brown:7});
  const brownStock=shared.state.stocks.find(x=>x.productId==='brown');
  brownStock.name='白うさぎと黒うさぎのチョコパン　2種×2個';
  // A historic delivery can be fully sold and still needs its original record sheet.
  for(const stock of shared.state.stocks.filter(x=>x.roundId===round.id))
    addSale(shared.state,stock,{qty:stock.qty,destinationType:'external',paymentStatus:'paid'});
  for(let i=0;i<25;i++)round.products.push({id:`extra-${i}`,name:i===0?'白うさぎと黒うさぎのチョコパン　2種×2個':`商品${i}`,category:'パン',price:200,faxOrder:100+i});
  shared.state.buyers=Array.from({length:16},(_,i)=>({id:`buyer-${i}`,name:`購入者${i+1}`,kana:`あ${String(i).padStart(2,'0')}`,active:true,fixed:[]}));
  for(let i=0;i<16;i++)round.orders[`buyer-${i}`]={name:`購入者${i+1}`,quantities:i===0?
    Object.fromEntries(round.products.filter(p=>p.id.startsWith('extra-')).map(p=>[p.id,1])):{milk:1}};
  const unchanged=structuredClone(shared.state);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await page.locator('.stage-3 > .stage-trigger').click();
  await expect(page.getByRole('button',{name:'販売記録表を印刷'})).toBeVisible();
  await expect(page.getByRole('button',{name:'個人仕分け表を印刷'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'欠品確認'})).toBeVisible();
  await installPreviewProbe(page);
  for(const width of [320,375,430,1280]){
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/print-entry-${width}.png`});
  }
  const salesUrl=await openPdf(page,'販売記録表を印刷');
  const sales=await pdfBytes(page,salesUrl);
  const salesDoc=await PDFDocument.load(sales);
  expect(salesDoc.getPageCount()).toBe(1);
  expect(salesDoc.getTitle()).toBe('販売記録表 2026-09-11');
  await fs.writeFile('test-results/sales-print-a4.pdf',sales);
  // The active preview is not revoked while the next independent one opens.
  const repeat=await openPdf(page,'販売記録表を印刷');expect(repeat).not.toBe(salesUrl);
  expect((await pdfBytes(page,salesUrl)).length).toBe(sales.length);
  const sortingUrl=await openPdf(page,'個人仕分け表を印刷');
  const sorting=await pdfBytes(page,sortingUrl);
  const sortingDoc=await PDFDocument.load(sorting);
  expect(sortingDoc.getPageCount()).toBe(1);
  expect(sortingDoc.getTitle()).toBe('個人仕分け・集金袋用 2026-09-11');
  await fs.writeFile('test-results/sorting-print-a4.pdf',sorting);
  expect(await page.evaluate(()=>[window.__prints,window.__dialogs])).toEqual([0,0]);
  await page.evaluate(()=>{window.open=window.__nativeOpen;});
  const downloads=[];context.on('page',p=>p.on('download',d=>downloads.push(d)));
  const popupPromise=page.waitForEvent('popup');
  await page.getByRole('button',{name:'販売記録表を印刷'}).click();
  const popup=await popupPromise;
  await expect.poll(()=>popup.url().startsWith('blob:')||downloads.length>0).toBe(true);
  await popup.close();
  await expect(page.getByRole('heading',{name:'欠品確認'})).toBeVisible();
  expect(shared.revision).toBe(0);expect(shared.state).toEqual(unchanged);
});

test('仕分けが2枚必要な場合は各ページへ均等に置き、空白の追加ページを作らない',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const round=newRound(shared.state,'2026-10-16');shared.state.rounds.push(round);
  shared.state.buyers=Array.from({length:21},(_,i)=>({id:`b-${i}`,name:`購入者${i+1}`,kana:`あ${String(i).padStart(2,'0')}`,active:true,fixed:[]}));
  shared.state.buyers.forEach(b=>{round.orders[b.id]={name:b.name,quantities:{milk:1}};});
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
  await page.locator('.stage-3 > .stage-trigger').click();
  await installPreviewProbe(page);
  const bytes=await pdfBytes(page,await openPdf(page,'個人仕分け表を印刷'));
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(2);
  await fs.writeFile('test-results/sorting-print-two-pages-a4.pdf',bytes);
  expect(shared.revision).toBe(0);
});

test('11/5レビュー：実使用、保存済み財政・家庭請求、余剰振替を別々に確定し3幅で照合',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'nov5-snack',roundId:r.id,date:r.date,name:'隔離おやつ',test:true,entryMode:'round',lines:[
    {id:'bean',name:'こしあんぱん',qty:26,used:4,usedConfirmed:true,cost:130},
    {id:'apple',name:'りんごデニッシュ',qty:19,used:4,usedConfirmed:true,cost:151},
    {id:'white',name:'白パン',qty:16,used:0,usedConfirmed:true,cost:95},
  ]};shared.state.events.push(e);r.eventIds.push(e.id);
  const st={id:'jelly-stock',roundId:r.id,date:r.date,name:'隔離ゼリー',qty:2,cost:70,price:270,test:true};
  shared.state.stocks.push(st);r.stockIds.push(st.id);
  const jelly=transferStockToSnack(shared.state,st.id,e.id,1);
  for(const [id,n] of [['bean',4],['apple',3],['white',5]])transfer(shared.state,e,e.lines.find(l=>l.id===id),n,200,r.date);
  saveSnackSection(shared.state,e.id,'fiscal',[{lineId:'bean',qty:4},{lineId:'apple',qty:4},{lineId:jelly.id,qty:1}]);
  saveSnackSection(shared.state,e.id,'direct',[{buyerId:'hori',lineId:'bean',qty:2,unitPrice:150},{buyerId:'hori',lineId:'apple',qty:2,unitPrice:150},{buyerId:'hori',lineId:'white',qty:11,unitPrice:150}]);
  const group={id:'common',label:'共通単価',unitPrice:150,lineIds:['bean','apple'],quantities:{bean:16,apple:10}};
  saveSnackSection(shared.state,e.id,'common',{groups:[group],household:[{buyerId:'hori',groupId:'common',lineId:null,qty:26,unitPrice:150}]});
  await backend(context,shared);await login(page);
  expect(await page.getByRole('button',{name:'注文回を作成'}).evaluate(el=>getComputedStyle(el).borderWidth)).toBe('0px');
  expect(await page.locator('.round-list-item .tag-テスト').evaluate(el=>parseFloat(getComputedStyle(el).borderRadius))).toBeGreaterThan(15);
  await mobileShots(page,'nov5-round-design');
  expect(await page.locator('.round-list-item').first().evaluate(el=>parseFloat(getComputedStyle(el,'::after').height))).toBeGreaterThan(1);
  expect(await page.locator('.round-list-item').first().evaluate(el=>parseFloat(getComputedStyle(el,'::after').height))).toBeLessThan(4);
  await page.locator('.round-list-item').click();
  await openAfter(page,'おやつの仕分け');
  await expect(page.locator('.snack-claim').filter({hasText:'保存済み財政分'})).toContainText('請求未確定');
  await expect(page.locator('.snack-claim').filter({hasText:'保存済み財政分'})).toContainText('1,194円');
  await page.locator('.snack-stock-facts > summary').click();
  await page.getByRole('button',{name:/仕入単価 70円.*訂正/}).click();
  await expect(page.getByText('確定済みの仕入単価：')).toContainText('70円');
  await page.getByRole('button',{name:'閉じる',exact:true}).first().click();
  await expect(page.getByLabel('こしあんぱん おやつ使用数')).toHaveCount(0);
  await expect(page.getByRole('region',{name:'おやつ数量照合表'}).locator('tr').filter({hasText:'こしあんぱん'})).toContainText('22');
  expect(shared.state.events[0].snackDraft.household).toHaveLength(4);

  await snackStep(page,'財政請求');
  await expect(page.getByRole('button',{name:'財政分を途中保存'})).toBeVisible();
  await snackStep(page,'個別請求');
  const buyerDetail=page.locator('.snack-direct-buyer').filter({hasText:'ホリ'});
  await expect(buyerDetail.locator('summary')).toContainText('こしあんぱん ×2');await expect(buyerDetail.locator('summary')).toContainText('2,250円');
  await buyerDetail.locator('summary').click();
  await expect(buyerDetail.locator('tr').filter({hasText:'こしあんぱん'})).toContainText('300円');
  await expect(buyerDetail.locator('thead')).toContainText('単価');
  await buyerDetail.locator('tr').filter({hasText:'こしあんぱん'}).getByRole('button',{name:'編集'}).click();
  await expect(page.getByLabel('割り当てる商品')).toHaveValue('bean');
  const table=page.getByRole('region',{name:'おやつ数量照合表'});
  await expect(table).toContainText('未振分');
  await expect(table.locator('tr').filter({hasText:'こしあんぱん'})).toContainText('22');
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    await table.scrollIntoViewIfNeeded();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/nov5-snack-table-${width}.png`});
  }
  await page.locator('.after-work').filter({has:page.locator('summary',{hasText:'販売用の仕分け'})}).locator('summary').first().click();
  const modes=page.getByRole('group',{name:'販売先割当の入力方法'});
  await expect(modes.locator('button')).toHaveCount(2);
  const layout=await modes.locator('button').evaluateAll(buttons=>buttons.map(x=>({radius:getComputedStyle(x).borderRadius,height:x.getBoundingClientRect().height})));
  expect(layout[0]).toEqual(layout[1]);
  await modes.getByRole('button',{name:'商品から複数人へ割当'}).click();
  await expect(modes.getByRole('button',{name:'商品から複数人へ割当'})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'おやつ請求を確定して集金へ反映'}).click();
  expect(shared.state.events[0].billing.fiscal).toHaveLength(3);
  expect(shared.state.events[0].lines.map(l=>l.used)).toEqual([4,4,0,1]);
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await expect(page.locator('.snack-claim').filter({hasText:'確定した財政請求'})).toContainText('1,194円');
});

test('11/4レビュー：商品先行のおやつ直接割当を複数家庭へ途中保存・再読込',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push(...['小松','あゆみ','秋葉','青木'].map((name,i)=>({id:'snack-family-'+i,name,kana:['こまつ','あゆみ','あきば','あおき'][i],active:true,fixed:[]})));
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'nov4-snack',roundId:r.id,date:r.date,name:'隔離おやつ',test:true,lines:[{id:'white',name:'白パン',qty:8,used:0,cost:90}]};
  e.snackDraft={label:'',fiscal:[],groups:[],household:[
    {buyerId:'snack-family-0',lineId:'white',qty:1,unitPrice:110},
    {buyerId:'snack-family-1',lineId:'white',qty:1,unitPrice:120},
  ]};
  shared.state.events.push(e);r.eventIds.push(e.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');

  await snackStep(page,'個別請求');await page.getByRole('button',{name:'商品から',exact:true}).click();
  await page.getByLabel('割り当てる商品').selectOption('white');
  for(const [name,qty] of [['小松',1],['あゆみ',2],['秋葉',1],['青木',1]])await setQty(page,'白パン '+name+'の数量',qty);
  await closeToast(page);
  for(const width of [320,375,430]){
    await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:`test-results/nov4-snack-product-${width}.png`});
  }
  await page.getByRole('button',{name:'この商品の直接割当を保存'}).click();
  expect(shared.state.events[0].snackDraft.household.map(x=>x.qty)).toEqual([1,2,1,1]);
  expect(shared.state.events[0].snackDraft.household.map(x=>x.unitPrice)).toEqual([110,120,110,110]);
  expect(shared.state.events[0].billing).toBeUndefined();
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await snackStep(page,'個別請求');await page.getByRole('button',{name:'商品から',exact:true}).click();
  await page.getByLabel('割り当てる商品').selectOption('white');
  await expect(page.locator('.product-buyer-assignment')).toContainText('選んだ数量 5個');
  expect(shared.state.events[0].snackDraft.household.reduce((n,x)=>n+x.qty,0)).toBe(5);
});

test('11/4レビュー：レモン1個の既存割当へ7個追加し、原価未確定の振替元を編集',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push(...['検証A','検証B','検証C'].map((name,i)=>({id:'nov4-'+i,name,kana:'けんしょう',active:true,fixed:[]})));
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const sale=saveOtherSale(shared.state,{name:'隔離レモン',date:r.date,qty:8,unitPrice:120,unitCost:0,paymentStatus:'unpaid',test:true});
  sale.allocations=[{buyerId:'nov4-0',qty:1,chargeRoundId:r.id}];
  const e={id:'nov4-jelly',roundId:r.id,date:r.date,name:'隔離おやつ',test:true,lines:[{id:'qa-base',name:'既存おやつ',qty:1,used:0,cost:50}]};shared.state.events.push(e);r.eventIds.push(e.id);
  const st={id:'nov4-jelly-stock',roundId:r.id,date:r.date,name:'隔離甘夏ゼリー',category:'その他',qty:2,price:200,cost:null,test:true};shared.state.stocks.push(st);r.stockIds.push(st.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'販売用の仕分け');
  await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
  await page.getByLabel('販売商品を絞り込む').getByRole('button',{name:'その他',exact:true}).click();
  const lemon=page.getByRole('button',{name:/隔離レモン 未割当 7個/});
  await lemon.click();
  const lemonBottom=(await lemon.boundingBox()).y+(await lemon.boundingBox()).height;
  expect((await page.locator('.product-buyer-assignment').boundingBox()).y-lemonBottom).toBeLessThan(16);
  await lemon.click();await expect(page.locator('.product-buyer-assignment')).toHaveCount(0);
  await lemon.click();
  await expect(page.locator('.product-buyer-assignment')).toContainText('割当済み 1個');
  await mobileShots(page,'nov5-lemon-inline');
  await setQty(page,'隔離レモン 検証Bの数量',3);await setQty(page,'隔離レモン 検証Cの数量',4);
  await expect(page.getByLabel('保存済みの割当を訂正・取消する理由')).toHaveCount(0);
  await page.getByRole('button',{name:'この商品の割当をまとめて保存'}).click();
  expect(shared.state.otherSales[0].allocations.reduce((n,x)=>n+x.qty,0)).toBe(8);
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'販売用の仕分け');
  await page.getByRole('button',{name:'商品から複数人へ割当'}).click();await page.getByLabel('販売商品を絞り込む').getByRole('button',{name:'その他',exact:true}).click();
  await page.locator('.completed-stocks > summary').click();await page.locator('.completed-stocks .assignment-product-choice').filter({hasText:'隔離レモン'}).click();
  await expect(page.locator('.product-buyer-assignment')).toContainText('未割当 0個');
  await page.locator('.after-work').filter({has:page.locator('summary',{hasText:'おやつの仕分け'})}).locator('summary').first().click();
  await page.locator('.stock-to-snack > summary').click();await page.getByLabel('販売用の商品').selectOption(st.id);
  await page.getByRole('button',{name:'おやつへ振替して保存'}).click();
  const stockFacts=page.locator('.snack-stock-facts');
  if(await stockFacts.getAttribute('open')===null)await stockFacts.locator(':scope > summary').click();
  await stockFacts.getByRole('button',{name:/仕入単価 未確定.*確定・入力/}).click();
  await page.getByLabel('この注文回の仕入単価（直接入力可）').fill('75');
  await page.getByRole('button',{name:'仕入単価を確定'}).click();
  expect(shared.state.stocks.find(x=>x.id===st.id).cost).toBe(75);
  expect(shared.state.events[0].lines.find(x=>x.sourceStockId===st.id).cost).toBe(75);
  expect(shared.state.events[0].snackDraft.fiscal[0].qty).toBe(1);
});

test('11/4レビュー：購入者から商品へ切替えても同じ入力を一度だけ保存',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  shared.state.buyers.push(...['検証A','検証B'].map((name,i)=>({id:'switch-'+i,name,kana:'けんしょう',active:true,fixed:[]})));
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const st={id:'switch-stock',roundId:r.id,date:r.date,name:'隔離パン',category:'パン',qty:3,price:140,cost:80,test:true};
  shared.state.stocks.push(st);r.stockIds.push(st.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'販売用の仕分け');
  const work=page.locator('.sales-workspace:visible');
  await work.locator('.buyer-index').getByRole('button',{name:'すべて',exact:true}).click();
  await work.getByRole('button',{name:'検証A',exact:true}).click();
  await setQty(work,'隔離パン 割当数量',1);
  await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
  await work.getByRole('button',{name:/隔離パン 未割当 3個/}).click();
  await expect(work.getByRole('button',{name:'隔離パン 検証Aの数量 1、直接入力する'})).toBeVisible();
  await setQty(work,'隔離パン 検証Bの数量',2);
  await work.getByRole('button',{name:'この商品の割当をまとめて保存'}).click();
  expect(shared.state.sales.reduce((n,x)=>n+x.qty,0)).toBe(3);
  await page.getByRole('button',{name:'購入者からまとめて割当'}).click();
  await expect(work.getByRole('button',{name:'隔離パン 割当数量 0、直接入力する'})).toHaveCount(0);
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'販売用の仕分け');
  expect(shared.state.sales.filter(x=>x.stockId===st.id).map(x=>x.qty).sort()).toEqual([1,2]);
  expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='switch-1').onsite).toBe(280);
});

test('11/5レビュー：保存済みの商品別数量から共通候補を出し、手動単価を守る',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'weighted-price',roundId:r.id,date:r.date,name:'隔離おやつ',test:true,lines:[
    {id:'bean-weight',name:'こしあんぱん',qty:11,used:0,cost:130},
    {id:'apple-weight',name:'りんごデニッシュ',qty:12,used:0,cost:151},
  ],snackDraft:{label:'',fiscal:[],household:[],groups:[{id:'price',label:'共通',lineIds:['bean-weight','apple-weight'],quantities:{'bean-weight':11,'apple-weight':12},unitPrice:null}]}};
  shared.state.events.push(e);r.eventIds.push(e.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');

  await snackStep(page,'共通単価請求');const group=page.locator('.snack-group');
  await expect(group.getByLabel('1個の共通単価')).toHaveValue('150');
  await expect(group).toContainText('商品別原価の合計 3,242円');
  await setQty(page,'こしあんぱん 共通単価の対象数',0);
  await expect(group.getByLabel('1個の共通単価')).toHaveValue('160');
  await group.getByLabel('1個の共通単価').fill('170');
  await setQty(page,'こしあんぱん 共通単価の対象数',1);
  await expect(group.getByLabel('1個の共通単価')).toHaveValue('170');
  await page.getByRole('button',{name:'共通単価分を途中保存'}).click();
  expect(shared.state.events[0].snackDraft.groups[0].unitPrice).toBe(170);
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');

  await snackStep(page,'共通単価請求');await expect(page.locator('.snack-group').getByLabel('1個の共通単価')).toHaveValue('170');
  await mobileShots(page,'nov5-weighted-price');
});

test('11/5レビュー：午後の共通単価の既存購入者を全員から選び、保存後も食数を維持',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  for(const [i,name] of ['森本','花房','西尾'].entries())shared.state.buyers.push({id:'family-'+i,name,kana:['もりもと','はなふさ','にしお'][i],active:false,testOnly:true,fixed:[]});
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'common-buyers',roundId:r.id,date:r.date,name:'隔離おやつ',test:true,lines:[{id:'bean',name:'こしあんぱん',qty:3,cost:130,used:0}],snackDraft:{label:'',fiscal:[],household:[],groups:[{id:'common',label:'共通単価',lineIds:['bean'],quantities:{bean:3},unitPrice:130,priceMode:'auto'}]}};
  shared.state.events.push(e);r.eventIds.push(e.id);await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await snackStep(page,'共通単価請求');await page.locator('.snack-group details > summary').click();
  for(const name of ['森本','花房','西尾'])await expect(page.getByRole('button',{name:new RegExp(`^共通単価 ${name}の数量 0、直接入力する$`)})).toBeVisible();
  for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await page.locator('.snack-group .buyer-quantity-grid').scrollIntoViewIfNeeded();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/nov5-common-buyers-${width}.png`});}
  for(const name of ['森本','花房','西尾'])await setQty(page,`共通単価 ${name}の数量`,1);
  await expect(page.locator('.snack-group')).toContainText('未割当 0個');await page.getByRole('button',{name:'共通単価分を途中保存'}).click();
  expect(shared.state.events[0].snackDraft.household.map(x=>x.qty)).toEqual([1,1,1]);
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');await snackStep(page,'共通単価請求');await page.locator('.snack-group details > summary').click();
  for(const name of ['森本','花房','西尾'])await expect(page.getByRole('button',{name:new RegExp(`共通単価 ${name}の数量 1`)})).toBeVisible();
});

test('11/5レビュー：午後の集金一覧の1行操作、金額直下の全商品内訳、直前の誤受取取消',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-10-16',true);r.status='納品済み';r.shortageConfirmation='none';r.collectionLive=true;shared.state.rounds.push(r);
  r.orders.hori={name:'堀',quantities:{brown:1}};r.orders.asano={name:'浅野',quantities:{brown:1}};
  shared.state.receivableItems.push({id:'past-due',kind:'opening',buyerId:'hori',date:'2026-09-11',amount:380,reason:'未受取',note:'前回の注文'});
  shared.state.otherSales.push({id:'lemon',name:'無農薬青レモン',date:r.date,qty:1,unitPrice:100,unitCost:0,paymentStatus:'unpaid',test:true,void:false,history:[],allocations:[{buyerId:'hori',qty:1,chargeRoundId:r.id}]});
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await page.locator('.stage-4 > .stage-trigger').click();
  const hori=page.locator('.collection-entry[data-buyer="hori"]'),asano=page.locator('.collection-entry[data-buyer="asano"]');
  await expect(hori.locator('.collection-pay')).toHaveCount(2);await expect(asano.locator('.collection-pay')).toHaveCount(1);
  await expect(hori.locator('.collection-pay').first()).toHaveText('未収分受取');
  await expect(hori.locator('.collection-pay').last()).toHaveText('今回分受取');
  expect(await hori.locator('.pay-past').evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(await hori.locator('.pay-current').evaluate(el=>getComputedStyle(el).backgroundColor));
  for(const width of [320,375,430]){await page.setViewportSize({width,height:812});
    const dimensions=await page.evaluate(()=>['hori','asano'].map(id=>{const row=document.querySelector(`[data-buyer="${id}"]`),overview=row.querySelector('.collection-overview'),amount=row.querySelector('.collection-amount'),buttons=[...row.querySelectorAll('.collection-pay')];return {height:overview.getBoundingClientRect().height,amountX:amount.getBoundingClientRect().x,buttons:buttons.map(b=>b.getBoundingClientRect().y)};}));
    expect(dimensions.every(x=>x.height<=52&&new Set(x.buttons).size===1)).toBe(true);expect(Math.abs(dimensions[0].amountX-dimensions[1].amountX)).toBeLessThan(3);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/nov5-collections-${width}.png`});}
  await hori.locator('.collection-open').click();await hori.locator('.collection-totals > details').first().locator(':scope > summary').click();
  await expect(hori.locator('.collection-charge-lines').first()).toContainText('黒糖ブレッド');await expect(hori.locator('.collection-charge-lines').first()).toContainText('無農薬青レモン');
  await expect(hori.locator('.collection-charge-lines').first()).toContainText('商品明細合計');
  await expect(hori.locator('.collection-charge-lines').nth(1)).toContainText('2026-09-11');
  const before=collections(shared.state,'','',r.id,true).find(x=>x.id==='hori').total;
  await hori.getByRole('button',{name:'今回分受取'}).click();await expect(page.locator('.collection-undo')).toBeVisible();
  await page.locator('.collection-undo button').click();expect(shared.state.collectionEntries).toHaveLength(1);expect(shared.state.collectionCorrections[0].reason).toBe('操作ミス（現金の受取なし）');
  expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='hori').total).toBe(before);
});

test('11/6レビュー：過去回の受取と今回の未受取を分け、氏名を省略しない',async({page,context})=>{
  const shared={state:preparedState(),revision:0};shared.state.buyers.find(b=>b.id==='asano').name='検証用の長い姓名';
  const old=newRound(shared.state,'2026-09-11',true);old.collectionLive=true;old.status='納品済み';shared.state.rounds.push(old);old.orders.asano={name:'検証用の長い姓名',quantities:{brown:3}};
  const current=newRound(shared.state,'2026-10-16',true);current.status='納品済み';current.shortageConfirmation='none';current.collectionLive=true;
  current.orders.asano={name:'検証用の長い姓名',quantities:{brown:1}};shared.state.rounds.push(current);
  shared.state.collectionEntries.push({id:'old-cash',roundId:old.id,buyerId:'asano',date:'2026-10-23',received:1234,adjustment:0,note:'全額受取'});
  await backend(context,shared);await login(page);await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();await page.locator('.stage-4 > .stage-trigger').click();
  const row=page.locator('.collection-entry[data-buyer="asano"]');await expect(row.locator('.collection-buyer-name')).toHaveText('検証用の長い姓名');
  await expect(row.locator('.collection-context')).toHaveText('未収分 56円 ／ 今回分 430円');
  await expect(row.getByRole('button',{name:'今回分受取'})).toBeVisible();
  await row.locator('.collection-open').click();
  await row.getByRole('button',{name:'請求・過去の履歴を調べる'}).click();
  await expect(row.locator('.collection-expanded')).toContainText('2026-09-11 請求分未収 56円');
  await expect(row.locator('.collection-history')).toContainText('2026-10-23 実際受取 1,234円');
  await row.locator('.collection-open').click();
  await expect(row.locator('.collection-context')).toHaveText('未収分 56円 ／ 今回分 430円');
  await page.locator('.collection-completed > summary').click();
  for(const width of [320,375,430]){await page.setViewportSize({width,height:812});
    expect(await row.locator('.collection-buyer-name').evaluate(el=>getComputedStyle(el).textOverflow)).not.toBe('ellipsis');
    expect(await row.locator('.collection-buyer-name').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    const columns=await row.evaluate(el=>{const name=el.querySelector('.collection-buyer-name').getBoundingClientRect(),amount=el.querySelector('.collection-amount').getBoundingClientRect();return {nameRight:name.right,amountLeft:amount.left};});
    expect(columns.nameRight).toBeLessThanOrEqual(columns.amountLeft);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await row.scrollIntoViewIfNeeded();await page.screenshot({path:`test-results/nov6-collection-origin-${width}.png`});
    await row.locator('.collection-open').click();
    await row.locator('.collection-expanded').screenshot({path:`test-results/work4-collection-detail-${width}.png`});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await row.locator('.collection-open').click();}
  expect(shared.state.collectionEntries).toHaveLength(1);expect(shared.state.collectionEntries[0].roundId).toBe(old.id);
});

test('11/6レビュー：販売用の1個を既存共通単価へ追加し、24食を維持して再読込',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'nov6-event',roundId:r.id,date:r.date,name:'おやつ用',test:true,lines:[
    {id:'bean',name:'こしあんぱん',qty:26,cost:130,used:0},
    {id:'apple',name:'りんごデニッシュ',qty:19,cost:151,used:0},
  ]};shared.state.events.push(e);r.eventIds.push(e.id);
  saveSnackSection(shared.state,e.id,'fiscal',[{lineId:'bean',qty:4},{lineId:'apple',qty:4}]);
  saveSnackSection(shared.state,e.id,'common',{groups:[{id:'existing',label:'既存の共通単価',lineIds:['bean','apple'],quantities:{bean:11,apple:12},unitPrice:150,priceMode:'auto'}],
    household:[{buyerId:'hori',groupId:'existing',lineId:null,qty:22,unitPrice:150},{buyerId:'asano',groupId:'existing',lineId:null,qty:2,unitPrice:150}]});
  const st={id:'apple-stock',roundId:r.id,date:r.date,name:'りんごデニッシュ',category:'パン',qty:5,cost:151,price:190,test:true};
  shared.state.stocks.push(st);r.stockIds.push(st.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await expect(page.locator('.snack-group')).toContainText('1個超過');
  await snackStep(page,'共通単価請求');
  await page.locator('.snack-group details > summary').click();await expect(page.locator('.snack-group details')).toContainText('1個超過');
  await page.locator('.stock-to-snack > summary').click();await page.getByLabel('販売用の商品').selectOption(st.id);
  await page.getByLabel('振替先の用途').selectOption('common');await page.getByLabel('追加先の共通単価').selectOption('existing');
  await expect(page.locator('.stock-to-snack').getByLabel('請求単価')).toHaveCount(0);
  await page.getByRole('button',{name:'おやつへ振替して保存'}).click();
  expect(shared.state.events[0].snackDraft.groups).toHaveLength(1);
  expect(shared.state.events[0].snackDraft.household.reduce((n,x)=>n+x.qty,0)).toBe(24);
  await expect(page.locator('.snack-group')).toContainText('対象 24個');await expect(page.locator('.snack-group')).toContainText('未割当 0個');
  for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await page.locator('.snack-group').scrollIntoViewIfNeeded();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/nov6-common-${width}.png`});}
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await expect(page.locator('.snack-group')).toContainText('対象 24個');expect(shared.state.events[0].stockTransferHistory).toHaveLength(1);
});

test('11/6レビュー：請求割当前の販売振替3個を同じ記録で2個へ訂正',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const r=newRound(shared.state,'2026-10-16',true);r.status='注文確定';shared.state.rounds.push(r);
  const e={id:'correction-event',roundId:r.id,date:r.date,name:'おやつ用',test:true,lines:[
    {id:'apple',productId:'apple',name:'りんごデニッシュ',qty:19,used:0,cost:151},
  ]};shared.state.events.push(e);r.eventIds.push(e.id);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await snackStep(page,'販売用へ振替');await page.getByRole('button',{name:'数量を指定して振替'}).click();
  await setQty(page,'振り替える数量',3);
  await page.getByRole('button',{name:'振り替えて販売用に追加'}).click();
  await expect(page.locator('.snack-transfer-entry')).toContainText('3');
  expect(shared.state.events[0].snackDraft).toBeUndefined();
  const id=shared.state.stocks[0].id;
  await setQty(page,'りんごデニッシュ 販売用振替の保存済み数量を訂正',2);
  await page.getByLabel('訂正理由').fill('販売記録を確認して訂正');
  await page.getByRole('button',{name:'訂正を保存'}).click();
  await expect(page.locator('.snack-transfer-entry')).toContainText('2');
  expect(shared.state.stocks).toHaveLength(1);expect(shared.state.stocks[0].id).toBe(id);
  expect(shared.state.stocks[0].transferHistory[0]).toMatchObject({previous:3,updated:2});
  for(const width of [320,375,430]){await page.setViewportSize({width,height:812});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.locator('.snack-billing').scrollIntoViewIfNeeded();
    await page.screenshot({path:`test-results/nov6-transfer-correction-${width}.png`});
  }
  await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
  await expect(page.locator('.snack-transfer-entry')).toContainText('2');
});

test('11/15レビュー：確定済み白パン1個の請求を訂正し、余った1個を販売へ振り替える',async({page,context})=>{
 const shared={state:preparedState(),revision:0},s=shared.state;
 const r=newRound(s,'2026-10-16',true);r.status='注文確定';s.rounds.push(r);
 const line={id:'white-correct',productId:'white',name:'天然酵母ハイジの白パン',qty:16,used:11,usedConfirmed:true,cost:95};
 const e={id:'white-event',roundId:r.id,date:r.date,name:'おやつ用',test:true,entryMode:'round',lines:[line],
  billing:{label:'おやつ用',fiscal:[],household:[{buyerId:'hori',lineId:line.id,qty:1,unitPrice:100},{buyerId:'asano',groupId:'white-group',lineId:null,qty:10,unitPrice:100}],
   groups:[{id:'white-group',label:'共通単価',lineIds:[line.id],quantities:{[line.id]:10},unitPrice:100,priceMode:'manual'}]}};
 s.events.push(e);r.eventIds.push(e.id);r.orders.hori={name:'ホリ',quantities:{brown:1}};r.products.find(p=>p.id==='brown').price=2670;confirmBilling(s,r.id,'hori',2770);s.billingReviews[0].at='2026-11-14T00:00:00Z';
 s.stocks.push({id:'white-stock',roundId:r.id,eventId:e.id,eventLineId:line.id,name:line.name,productId:line.productId,qty:5,cost:95,price:180,date:r.date,test:true});
 await backend(context,shared);await login(page);await page.clock.setFixedTime(new Date('2026-11-15T03:00:00Z'));await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await snackStep(page,'個別請求');
 await page.locator('.snack-direct-buyer').filter({hasText:'ホリ'}).locator('summary').click();
 await page.locator('.snack-direct-buyer').filter({hasText:'ホリ'}).getByRole('button',{name:'外す'}).click();
 await page.getByLabel('確定済み請求の訂正理由').fill('当日食べていなかったため');
 await page.getByRole('button',{name:'直接割当を途中保存'}).click();
 await expect(page.getByLabel('確定済み請求の訂正理由')).toHaveValue('当日食べていなかったため');
 await page.getByRole('button',{name:'おやつ請求を確定して集金へ反映'}).click();
 await expect.poll(()=>shared.state.events[0].billing.household.some(x=>x.buyerId==='hori')).toBe(false);
 expect(shared.state.events[0].lines[0].used).toBe(10);
 expect(billingAudit(shared.state,r.id).buyers.find(x=>x.buyerId==='hori').issues).toEqual([]);
 expect(billingAudit(shared.state,r.id).buyers.find(x=>x.buyerId==='hori')).toMatchObject({expected:2670,knownBag:2770,complete:true});
 expect(shared.state.collectionEntries).toHaveLength(0);
 await snackStep(page,'販売用へ振替');await page.getByRole('button',{name:'数量を指定して振替'}).click();
 await expect(page.getByText('振替可能 1個')).toBeVisible();await setQty(page,'振り替える数量',1);
 // This isolated product has no master price. Confirm a sales price instead
 // of trying to bypass the production guard for an unknown price.
 await page.getByLabel('通常販売価格（1個）').fill('180');
 await expect(page.getByRole('button',{name:'振り替えて販売用に追加'})).toBeEnabled();
 await page.getByRole('button',{name:'振り替えて販売用に追加'}).click();
 await expect.poll(()=>shared.state.stocks.reduce((n,x)=>n+x.qty,0)).toBe(6);
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await page.screenshot({path:`test-results/white-bread-correction-${width}.png`});}
 await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await expect(page.locator('.snack-billing')).toContainText('振替保存済み');
 await page.locator('.stage-4 > .stage-trigger').click();
 const row=page.locator('.collection-entry[data-buyer="hori"]');await expect(row).toContainText('2,670');await expect(row.getByRole('button',{name:'全額受取',exact:true})).toBeVisible();
 await row.getByRole('button',{name:'全額受取',exact:true}).click();
 await expect.poll(()=>shared.state.collectionEntries.at(-1)?.received).toBe(2670);
 expect(shared.state.billingReviews[0].bagAmount).toBe(2770);
 await expect(row.getByRole('button',{name:'全額受取',exact:true})).toHaveCount(0);
});

test('11/6レビュー Work4：過去の未充当受取を保持して今回分だけを受け取る',async({page,context})=>{
  const shared={state:preparedState(),revision:0};
  const old=newRound(shared.state,'2026-09-11',true);old.collectionLive=true;old.orders.asano={name:'浅野',quantities:{brown:3}};shared.state.rounds.push(old);
  const r=newRound(shared.state,'2026-10-16',true);r.status='納品済み';r.shortageConfirmation='none';r.orders.asano={name:'浅野',quantities:{brown:1}};shared.state.rounds.push(r);
  const original={id:'past-cash',roundId:old.id,buyerId:'asano',date:old.date,received:100,adjustment:0,note:'過去分の受取'};shared.state.collectionEntries.push(original);
  await backend(context,shared);await login(page);await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();await page.locator('.stage-4 > .stage-trigger').click();
  const row=page.locator('.collection-entry[data-buyer="asano"]');
  await expect(row.getByRole('button',{name:'今回分受取'})).toBeVisible();
  await row.getByRole('button',{name:'今回分受取'}).click();
  await expect(row.getByRole('button',{name:'今回分受取'})).toHaveCount(0);
  expect(shared.state.collectionEntries[0]).toEqual(original);
  expect(shared.state.collectionEntries[1]).toMatchObject({received:430,itemId:`round:${r.id}:asano`});
  expect(shared.state.collectionAllocations||[]).toHaveLength(0);
  await page.locator('.collection-undo button').click();
  await expect(row.getByRole('button',{name:'今回分受取'})).toBeVisible();
  await row.getByRole('button',{name:'今回分受取'}).click();
  await expect(row.getByRole('button',{name:'今回分受取'})).toHaveCount(0);
  expect(shared.state.collectionEntries).toHaveLength(3);
  expect(shared.state.collectionCorrections).toHaveLength(1);
});


test('11/7レビュー：仕分けを編集中・残り0でも元3→2を保存し、戻した1個を既存共通単価へ追加する',async({page,context})=>{
 const fixture=transferEditingFixture(),shared={state:fixture.s,revision:0};
 await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await snackStep(page,'共通単価請求');
 const group=page.locator('.snack-group').first();
 await group.getByLabel('請求名',{exact:true}).fill('編集中の共通単価');
 await setQty(page,'こしあんぱん 財政分',3);
 const entry=page.locator('.snack-billing-row').filter({hasText:'りんごデニッシュ（涼）'}).filter({has:page.locator('.snack-transfer-entry')}).locator('.snack-transfer-entry');
 await setQty(page,'りんごデニッシュ（涼） 販売用振替の保存済み数量を訂正',2);
 const editor=page.getByRole('region',{name:'りんごデニッシュ（涼）の振替数量訂正'});
 await expect(editor).toContainText('仕分けの編集中の値は保持');await expect(editor).toContainText('訂正可能な最小数量 0個');
 await editor.getByLabel('訂正理由').fill('販売実績を確認して訂正');
 await editor.getByRole('button',{name:'訂正を保存'}).click();
 await expect(entry).toContainText('2');
 expect(shared.state.stocks.find(x=>x.id===fixture.apple.id).qty).toBe(2);
 expect(shared.state.events[0].snackDraft.fiscal.find(x=>x.lineId==='bean').qty).toBe(4);
 await expect(group.getByLabel('請求名',{exact:true})).toHaveValue('編集中の共通単価');
 await snackStep(page,'財政請求');await expect(page.getByRole('button',{name:'こしあんぱん 財政分 3、直接入力する',exact:true})).toBeVisible();
 await snackStep(page,'共通単価請求');
 await setQty(group,'りんごデニッシュ（涼） 共通単価の対象数',13);
 await page.getByRole('button',{name:'共通単価分を途中保存',exact:true}).click();
 await expect(group).toContainText('対象 24個');
 expect(shared.state.events[0].snackDraft.groups[0]).toMatchObject({id:'original-common',unitPrice:150,priceMode:'manual'});
 expect(shared.state.events[0].snackDraft.household.find(x=>x.groupId).qty).toBe(24);
 await snackStep(page,'財政請求');await page.getByRole('button',{name:'財政分を途中保存',exact:true}).click();
 await snackStep(page,'販売用へ振替');
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await entry.scrollIntoViewIfNeeded();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/nov7-corrected-${width}.png`});}
 await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await snackStep(page,'販売用へ振替');await expect(page.locator('.snack-billing-row').filter({hasText:'りんごデニッシュ（涼）'}).locator('.snack-transfer-entry')).toContainText('2');
 await snackStep(page,'共通単価請求');
 await expect(page.locator('.snack-group').first()).toContainText('対象 24個');
 expect(shared.state.stocks.find(x=>x.id===fixture.apple.id).transferHistory.at(-1)).toMatchObject({previous:3,updated:2,reason:'販売実績を確認して訂正'});
});

test('11/7レビュー：白パン5個の未使用分を訂正し、使用済みの具体的な下限も示す',async({page,context})=>{
 const f=transferEditingFixture(),shared={state:f.s,revision:0};
 addSale(f.s,f.white,{qty:2,date:f.r.date,destinationType:'external',paymentStatus:'paid'});moveStock(f.s,f.white,1);
 await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await snackStep(page,'販売用へ振替');const entry=page.locator('.snack-billing-row').filter({hasText:'天然酵母ハイジの白パン'}).locator('.snack-transfer-entry');
 await setQty(page,'天然酵母ハイジの白パン 販売用振替の保存済み数量を訂正',3);
 const editor=page.getByRole('region',{name:'天然酵母ハイジの白パンの振替数量訂正'});
 await expect(editor).toContainText('販売済み 2個 ／ 再振替済み 1個 ／ 訂正可能な最小数量 3個');
 await editor.getByLabel('訂正理由').fill('未使用2個をおやつへ戻す');
 await editor.getByRole('button',{name:'訂正を保存'}).click();
 const updated=page.locator('.snack-billing-row').filter({hasText:'天然酵母ハイジの白パン'}).locator('.snack-transfer-entry');
 await expect(updated.getByRole('button',{name:'天然酵母ハイジの白パン 販売用振替の保存済み数量を訂正を減らす'})).toBeDisabled();
 await expect(updated).toContainText('販売済み 2個、再振替済み 1個。最小 3個');
 expect(shared.state.stocks.find(x=>x.id===f.white.id).qty).toBe(3);expect(shared.state.sales[0].qty).toBe(2);
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await updated.screenshot({path:`test-results/nov7-white-limits-${width}.png`});}
 await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await snackStep(page,'販売用へ振替');await expect(page.locator('.snack-billing-row').filter({hasText:'天然酵母ハイジの白パン'}).locator('.snack-transfer-entry')).toContainText('3');
});

test('11/7レビュー：保存競合でも訂正値と別区分の編集を保持し、再試行で一度だけ保存',async({page,context})=>{
 const f=transferEditingFixture(),shared={state:f.s,revision:0};await backend(context,shared);
 let fail=true;await context.route('https://test.supabase.co/rest/v1/rpc/wappan_save',async route=>{if(fail){fail=false;return route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({code:'40001',message:'CONFLICT'}),headers:{'access-control-allow-origin':'*'}});}return route.fallback();});
 await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await snackStep(page,'共通単価請求');await page.locator('.snack-group').first().getByLabel('請求名',{exact:true}).fill('保存前の編集');
 await setQty(page,'りんごデニッシュ（涼） 販売用振替の保存済み数量を訂正',2);
 const editor=page.getByRole('region',{name:'りんごデニッシュ（涼）の振替数量訂正'});
 await editor.getByLabel('訂正理由').fill('数量を確認');await editor.getByRole('button',{name:'訂正を保存'}).click();
 await expect(editor.getByRole('alert')).toContainText('入力内容は保持');await expect(editor.getByLabel('訂正理由')).toHaveValue('数量を確認');
 expect(shared.state.stocks.find(x=>x.id===f.apple.id).qty).toBe(3);
 await editor.getByRole('button',{name:'訂正を保存'}).click();await expect(editor).toHaveCount(0);
 expect(shared.state.stocks.find(x=>x.id===f.apple.id).transferHistory).toHaveLength(1);
 await snackStep(page,'共通単価請求');await expect(page.locator('.snack-group').first().getByLabel('請求名',{exact:true})).toHaveValue('保存前の編集');
});

test('11/7レビュー：実ログイン背景・ロゴ・フォームを3幅とPCで検証し、認証後は背景を外す',async({page,context})=>{
 await backend(context,{state:preparedState(),revision:0});await page.goto('/');
 await expect(page.getByRole('button',{name:'ログイン',exact:true})).toBeVisible();
 for(const {width,height} of [{width:320,height:667},{width:375,height:812},{width:430,height:932},{width:1280,height:900}]){
  await page.setViewportSize({width,height});
  const root=page.locator('#root');expect(await root.evaluate(el=>getComputedStyle(el,'::before').borderImageSource)).toContain('crayon-background');
  for(const name of ['メールアドレス','パスワード']){const box=await page.getByLabel(name,{exact:true}).boundingBox();expect(box.width).toBeGreaterThan(200);expect(box.height).toBeGreaterThanOrEqual(40);}
  await expect(page.locator('.school-logo')).toHaveAttribute('src',/ohisama_header_logo/);await expect(page.locator('.login-brand')).toHaveAttribute('src',/wappan_title_logo_display/);
  const brand=await page.locator('.login-brand').boundingBox();
  // The bread illustration occupies the top 220px of the 864px source;
  // later corner flourishes can sit beside the logo in the cream middle.
  const topBread=(width<=500?width:500)*220/864;
  await page.screenshot({path:`test-results/nov7-login-${width}.png`,fullPage:true});
  expect(topBread).toBeLessThanOrEqual(brand.y+1);
  const dimensions=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,viewport:innerWidth,decoration:getComputedStyle(document.getElementById('root'),'::before').width}));
  expect(dimensions.scroll,JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.viewport);
 }
 await page.setViewportSize({width:375,height:812});await login(page);
 await expect(page.locator('.workspace-header')).toBeVisible();
 expect(await page.locator('#root').evaluate(el=>getComputedStyle(el,'::before').borderImageSource)).toBe('none');
});

test('11/7集金再確認：旧受取を二重未収にせず終了、次回は確かな未収だけを表示',async({page,context})=>{
 const shared={state:preparedState(),revision:0},s=shared.state;
 const sep=newRound(s,'2026-09-11',true),oct=newRound(s,'2026-10-16',true);
 for(const r of [sep,oct]){r.status='納品済み';r.shortageConfirmation='none';r.invoice=100;}
 s.rounds.push(sep,oct);
 for(const [id,name,amount] of [['asano','淺野',790],['abe','安部',7280],['urabe','占部',1060],['hori','堀',2510]]){
  if(!s.buyers.some(x=>x.id===id))s.buyers.push({id,name,active:true,fixed:[]});
  sep.products.push({id:`bread-${id}`,name:`${name}の白パン`,price:amount,cost:100});
  sep.orders[id]={name,quantities:{[`bread-${id}`]:1}};
  oct.products.push({id:`later-${id}`,name:`${name}の10月分`,price:430,cost:100});
  oct.orders[id]={name,quantities:{[`later-${id}`]:1}};
  s.collectionEntries.push({id:`legacy-${id}`,roundId:sep.id,buyerId:id,date:'2026-10-23',received:id==='hori'?2130:amount,adjustment:0,note:'旧回の現金受取'});
 }
 await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/09/11'}).click();await page.locator('.stage-4 > .stage-trigger').click();
 await expect(page.locator('.collection-entry[data-buyer="asano"] .collection-open')).toContainText('受取済み');
 await page.getByRole('button',{name:'‹ 注文一覧へ'}).click();
 await page.locator('.round-list-shell').filter({hasText:'2026/09/11'}).locator('.round-list-menu > summary').click();
 await page.getByRole('button',{name:'未収を残して今回分を終了'}).click();
 await expect(page.getByText('今回分の未収：1人 ／ 380円')).toBeVisible();
 await expect(page.locator('.close-people')).not.toContainText('浅野');
 await page.getByRole('button',{name:'未収を残して今回分を終了'}).last().click();
 expect(shared.state.rounds[0].collectionClose).toBeTruthy();expect(shared.state.collectionEntries).toHaveLength(4);
 await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();await page.locator('.stage-4 > .stage-trigger').click();
 const asano=page.locator('.collection-entry[data-buyer="asano"]'),hori=page.locator('.collection-entry[data-buyer="hori"]');
 await expect(asano.getByRole('button',{name:'全額受取'})).toBeVisible();
 await expect(hori.getByRole('button',{name:'未収分受取'})).toBeVisible();
 await expect(hori.getByRole('button',{name:'今回分受取'})).toBeVisible();
 for(const width of [320,375,430,1280]){
  await page.setViewportSize({width,height:812});
  for(const pay of ['pay-full','pay-current','pay-past']){
   const button=page.locator('.collection-pay.'+pay).first();
   expect(await button.evaluate(x=>getComputedStyle(x).color)).toBe('rgb(255, 255, 255)');
   expect(await button.evaluate(x=>getComputedStyle(x).backgroundImage)).toContain('red-deep');
   expect(await button.evaluate(x=>getComputedStyle(x).backgroundSize)).toContain('100% 100%');
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/nov7-collection-repair-${width}.png`});
 }
});

test('11/7おやつ再確認：5工程の切替えは編集中数量を保持し、表の案内は数字に重ならない',async({page,context})=>{
 const f=transferEditingFixture(),shared={state:f.s,revision:0};
 const direct={id:'new-stock',roundId:f.r.id,date:f.r.date,name:'長い名前の販売用パン',qty:2,cost:100,price:170,test:true};
 shared.state.stocks.push(direct);f.r.stockIds.push(direct.id);
 await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 const steps=page.locator('.snack-work-step > summary');await expect(steps).toHaveCount(5);
 await setQty(page,'こしあんぱん 財政分',3);
 await snackStep(page,'共通単価請求');
 await expect(page.locator('.snack-work-step').filter({hasText:'財政請求'}).first()).not.toHaveAttribute('open','');
 await snackStep(page,'財政請求');await expect(page.getByLabel('こしあんぱん 財政分 直接入力')).toHaveValue('3');
 page.once('dialog',d=>d.dismiss());await page.locator('.stage-4 > .stage-trigger').click();
 await expect(page.locator('.stage-3 .stage-content')).toBeVisible();
 await snackStep(page,'販売用からおやつへ振替');
 await expect(page.getByLabel('販売用の商品')).toBeVisible();
 await expect(page.locator('.stock-to-snack .snack-past-transfers')).toHaveCount(0);
 const table=page.getByRole('region',{name:'おやつ数量照合表'});
 for(const width of [320,375,430,1280]){
  await page.setViewportSize({width,height:812});
  await expect(page.locator('.snack-scroll-hint')).toBeVisible();
  const hint=await page.locator('.snack-scroll-hint').boundingBox(),numbers=await table.boundingBox();
  expect(hint.y+hint.height).toBeLessThanOrEqual(numbers.y+1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:`test-results/nov7-snack-folds-${width}.png`});
 }
});

test('11/8レビュー：過去未収と今回分を表示し、失敗と応答喪失後も受取を二重登録しない',async({page,context})=>{
 const shared={state:preparedState(),revision:0};
 shared.state.buyers.push({id:'kondo-qa',name:'近藤',kana:'こんどう',active:true,fixed:[]});
 const old=newRound(shared.state,'2026-09-11');shared.state.rounds.push(old);
 const current=newRound(shared.state,'2026-10-16');current.products.find(p=>p.id==='brown').price=2460;
 current.orders['kondo-qa']={name:'近藤',quantities:{brown:1}};shared.state.rounds.push(current);
 current.orders.asano={name:'浅野',quantities:{milk:1}};
 shared.state.receivableItems=[{id:'old-claim',kind:'opening',buyerId:'kondo-qa',date:old.date,roundId:old.id,amount:2720,reason:'過去未収',note:'過去の未収'}];
 await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();
 await page.locator('.stage-4 > .stage-trigger').click();
 const row=page.locator('.collection-entry').filter({hasText:'近藤'});
 await expect(row.locator('.collection-split')).toHaveText('未収分 2,720円 ／ 今回分 2,460円');
 for(const width of [320,375,430]){
  await page.setViewportSize({width,height:812});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const textures=[];
  for(const button of [row.locator('.collection-pay.pay-past'),row.locator('.collection-pay.pay-current'),page.locator('.collection-pay.pay-full').first()]){
   expect(await button.evaluate(e=>getComputedStyle(e).backgroundImage)).toContain('red-deep');
   expect(await button.evaluate(e=>getComputedStyle(e).color)).toBe('rgb(255, 255, 255)');
   textures.push(await button.evaluate(e=>getComputedStyle(e).backgroundImage));
  }
  expect(new Set(textures).size).toBe(3);
  await page.screenshot({path:`test-results/nov8-collection-${width}.png`});
 }
 shared.saveMode='reject-once';
 await row.getByRole('button',{name:'未収分受取'}).click();
 await expect(page.getByRole('alert').filter({hasText:'2,720円は保存されていません'})).toBeVisible();
 expect(shared.state.collectionEntries).toHaveLength(0);
 shared.saveMode='lost-once';
 await row.getByRole('button',{name:'未収分受取'}).click();
 await expect(row.locator('.collection-split')).toHaveCount(0);
 expect(shared.state.collectionEntries).toHaveLength(1);
 expect(shared.state.collectionEntries[0].received).toBe(2720);
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();await page.locator('.stage-4 > .stage-trigger').click();
 await expect(page.locator('.collection-entry').filter({hasText:'近藤'})).toContainText('2,460円');
 expect(shared.state.collectionEntries).toHaveLength(1);
});

test('11/8レビュー：保留だけを除外して共有保存し、再読込後も件数が消える',async({page,context})=>{
 const shared={state:preparedState(),revision:0};
 const round=newRound(shared.state,'2026-10-30');
 round.pendingImports=[{id:'held-asano',raw:'浅野',productName:'浅野',qty:0,kind:'personal',buyerId:'',at:'2026-10-30T00:00:00Z'}];
 shared.state.rounds.push(round);
 await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
 await page.getByRole('button',{name:'保留中の注文 1行を確認'}).click();
 await page.getByRole('button',{name:'保留行を確認'}).click();
 await expect(page.locator('.batch-held-summary')).toContainText('保留 1行');
 await page.getByRole('button',{name:'浅野を編集'}).click();
 await page.getByLabel('扱い').selectOption('ignore');
 await expect(page.locator('.batch-held-summary')).toHaveCount(0);
 await expect(page.getByText('保存対象 0行／残る保留・要確認 0行')).toBeVisible();
 await page.getByRole('button',{name:'保存',exact:true}).click();
 expect(shared.state.rounds[0].pendingImports).toHaveLength(0);
 await page.reload();await page.locator('.round-list-item').click();
 await page.locator('.stage-1 > .stage-trigger').click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 await expect(page.getByRole('button',{name:'保留行を確認'})).toHaveCount(0);
});

test('貼り付け：未登録者の複数商品と園内販売を部分保存し、後から登録・再開・クリア',async({page,context})=>{
 const s=preparedState(),r=newRound(s,'2026-11-27');s.rounds.push(r);
 const shared={state:s,revision:0};await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
 await page.locator('.stage-1 > .stage-trigger').click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 const dialog=page.getByRole('dialog');
 const original='架空新規\n黒糖ブレッド 2\nミルクスティックパン 1\n園内販売\n黒糖ブレッド 3\nホリ\nミルクスティックパン 2\nおやつ用\n黒糖ブレッド 1';
 await dialog.getByRole('textbox',{name:'注文内容',exact:true}).fill(original);
 await dialog.getByRole('button',{name:'取込内容を確認'}).click();
 await expect(dialog.locator('.batch-import-group')).toContainText(['個人注文・架空新規','販売用','個人注文・ホリ','おやつ用']);
 await expect(dialog.getByText('保存対象 3行／残る保留・要確認 2行')).toBeVisible();
 await dialog.getByRole('button',{name:'保存',exact:true}).click();
 expect(shared.state.rounds[0].pendingImports).toHaveLength(2);
 expect(shared.state.rounds[0].orders.hori.quantities.milk).toBe(2);
 expect(salesOrderQuantities(shared.state,r.id).brown).toBe(3);
 expect(snackOrderQuantities(shared.state,r.id).brown).toBe(1);
 await expect(dialog.getByRole('button',{name:'架空新規さんを登録・選択'})).toBeVisible();
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();await page.locator('.stage-1 > .stage-trigger').click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 await expect(dialog.getByRole('button',{name:'架空新規さんを登録・選択'})).toBeVisible();
 await dialog.getByRole('button',{name:'架空新規さんを登録・選択'}).click();
 await dialog.locator('.buyer-add').getByLabel('よみがな').fill('かくうしんき');
 await dialog.locator('.buyer-add').getByRole('button',{name:'保存'}).click();
 await expect(dialog.getByText('保存対象 2行／残る保留・要確認 0行')).toBeVisible();
 await dialog.getByRole('button',{name:'保存',exact:true}).click();
 const buyer=shared.state.buyers.find(x=>x.name==='架空新規');
 expect(buyer).toBeTruthy();expect(shared.state.rounds[0].orders[buyer.id].quantities.brown).toBe(2);
 expect(shared.state.rounds[0].orders[buyer.id].quantities.milk).toBe(1);
 expect(shared.state.rounds[0].pendingImports).toHaveLength(0);
 await dialog.getByRole('textbox',{name:'注文内容',exact:true}).fill('未保存の文章 1');
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'未保存の作業をクリア'}).click();
 await expect(dialog.getByRole('textbox',{name:'注文内容',exact:true})).toHaveValue('');
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();await page.locator('.stage-1 > .stage-trigger').click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 await expect(page.getByRole('dialog').getByRole('textbox',{name:'注文内容',exact:true})).toHaveValue('');
 expect(shared.state.rounds[0].orders[buyer.id].quantities.brown).toBe(2);
});

test('貼り付け：保存失敗と明示クリアで未保存内容と保存済み注文を分ける',async({page,context})=>{
 const s=preparedState(),r=newRound(s,'2026-11-27');s.rounds.push(r);
 const shared={state:s,revision:0};await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/11/27'}).click();
 await page.locator('.stage-1 > .stage-trigger').click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('textbox',{name:'注文内容',exact:true}).fill('ホリ\n黒糖ブレッド 2');
 await dialog.getByRole('button',{name:'取込内容を確認'}).click();
 shared.saveMode='reject-once';await dialog.getByRole('button',{name:'保存',exact:true}).click();
 expect(shared.state.rounds[0].orders.hori?.quantities?.brown||0).not.toBe(2);
 await expect(dialog.getByRole('textbox',{name:'注文内容',exact:true})).toHaveValue('ホリ\n黒糖ブレッド 2');
 await dialog.getByRole('button',{name:'保存',exact:true}).click();
 expect(shared.state.rounds[0].orders.hori.quantities.brown).toBe(2);
 await dialog.getByRole('textbox',{name:'注文内容',exact:true}).fill('架空の未保存 1');
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'未保存の作業をクリア'}).click();
 expect(shared.state.rounds[0].orders.hori.quantities.brown).toBe(2);
 page.once('dialog',d=>d.accept());await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 await expect(page.getByRole('dialog').getByRole('textbox',{name:'注文内容',exact:true})).toHaveValue('');
});

test('11/9レビュー：別注文回の未収を保ち、購入者への販売とレモン外部1個を保存・再読込・集金照合',async({page,context})=>{
 const s=preparedState();s.buyers.push({id:'kondo-qa-1109',name:'近藤',kana:'こんどう',active:true,fixed:[]});
 const old=newRound(s,'2026-10-16',true),r=newRound(s,'2026-10-30',true);old.collectionLive=true;r.collectionLive=true;r.status='納品済み';s.rounds.push(old,r);
 s.receivableItems=[{id:'prior-2460',kind:'opening',buyerId:'kondo-qa-1109',date:old.date,roundId:old.id,amount:2460,reason:'過去未収',note:'前回分'}];
 const stock={id:'kondo-stock',roundId:r.id,date:r.date,name:'隔離パン',category:'パン',qty:3,price:450,cost:200,test:true};s.stocks.push(stock);r.stockIds.push(stock.id);
 const lemon=saveOtherSale(s,{name:'隔離レモン',date:r.date,qty:2,unitPrice:100,unitCost:0,paymentStatus:'unpaid',test:true});
 lemon.allocations=[{buyerId:'hori',qty:1,chargeRoundId:r.id}];
 const shared={state:s,revision:0};await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();await openAfter(page,'販売用の仕分け');
 await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
 await page.getByRole('button',{name:/隔離パン 未割当 3個/}).click();
 await setQty(page,'隔離パン 近藤の数量',2);
 await page.getByRole('button',{name:'この商品の割当をまとめて保存'}).click();
 await expect.poll(()=>shared.state.sales.filter(x=>x.buyerId==='kondo-qa-1109'&&x.chargeRoundId===r.id).length).toBe(1);
 await page.getByLabel('販売商品を絞り込む').getByRole('button',{name:'その他',exact:true}).click();
 await page.getByRole('button',{name:/隔離レモン 未割当 1個/}).click();
 await setQty(page,'支払済・外部販売',1);
 await page.getByRole('button',{name:'この商品の割当をまとめて保存'}).click();
 await expect.poll(()=>shared.state.otherSales.find(x=>x.id===lemon.id).paidExternalQty).toBe(1);
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();
 await page.locator('.stage-4 > .stage-trigger').click();
 const row=page.locator('.collection-entry').filter({hasText:'近藤'});
 await expect(row.locator('.collection-split')).toContainText('未収分 2,460円 ／ 今回分 900円');
 expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='kondo-qa-1109').onsite).toBe(900);
 await mobileShots(page,'nov9-kondo-collection');
 await page.getByRole('button',{name:'ヘルプ',exact:true}).click();await expect(page.getByText('操作マニュアルを見る')).toBeVisible();
});

test('11/10レビュー：保存済み商品から販売先を直接訂正し、同じ商品・販売数のまま請求先だけが移る',async({page,context})=>{
 const s=preparedState();s.buyers.push({id:'nishio-edit',name:'西尾',kana:'にしお',active:true,fixed:[]},{id:'kondo-edit',name:'近藤',kana:'こんどう',active:true,fixed:[]});
 const old=newRound(s,'2026-10-16',true),r=newRound(s,'2026-10-30',true);old.collectionLive=true;r.collectionLive=true;r.status='納品済み';r.shortageConfirmation='none';r.shortageReviewComplete=true;s.rounds.push(old,r);
 s.receivableItems=[{id:'prior-edit',kind:'opening',buyerId:'kondo-edit',date:old.date,roundId:old.id,amount:2460,reason:'過去未収',note:'前回分'}];
 const stock={id:'edit-stock',roundId:r.id,date:r.date,name:'とても長い名前のりんごデニッシュ',category:'パン',qty:3,price:450,cost:200,test:true};s.stocks.push(stock);r.stockIds.push(stock.id);
 const otherStock={id:'other-edit-stock',roundId:r.id,date:r.date,name:'レーズンスティック',category:'パン',qty:1,price:270,cost:100,test:true};s.stocks.push(otherStock);r.stockIds.push(otherStock.id);
 addSale(s,stock,{qty:3,date:r.date,price:450,buyerId:'nishio-edit',chargeRoundId:r.id,destinationType:'buyer',paymentStatus:'later'});
 const shared={state:s,revision:0};await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();await openAfter(page,'販売用の仕分け');
 await page.getByRole('button',{name:'商品から複数人へ割当'}).click();
 await page.getByRole('button',{name:/レーズンスティック 未割当 1個/}).click();
 await expect(page.locator('.allocation-editor-heading')).toContainText('レーズンスティック');
 await page.locator('.completed-stocks > summary').click();
 const choice=page.locator('.completed-stocks .assignment-product-choice').filter({hasText:'とても長い名前のりんごデニッシュ'});
 await expect(choice).toContainText('西尾 3個');await choice.click();
 await expect(page.locator('.allocation-editor-heading')).toContainText('とても長い名前のりんごデニッシュ');
 await expect(page.getByLabel('とても長い名前のりんごデニッシュ 近藤の数量')).toHaveCount(0);
 await mobileShots(page,'saved-assignment-review');
 await page.locator('.product-buyer-assignment .saved-assignment-row').filter({hasText:'西尾'}).click();
 await expect(page.getByText('とても長い名前のりんごデニッシュ　3個 ／ 現在：西尾')).toBeVisible();
 await page.locator('.modal').getByPlaceholder('名前を検索').fill('近藤');
 await page.locator('.modal .buyer-grid').getByRole('button',{name:'近藤',exact:true}).click();
 await expect(page.getByText('西尾 3個 → 近藤 3個')).toBeVisible();
 await page.getByRole('button',{name:'変更を保存'}).click();
 await expect.poll(()=>shared.state.sales.find(x=>x.stockId===stock.id).buyerId).toBe('kondo-edit');
 expect(shared.state.sales.filter(x=>x.stockId===stock.id&&!x.void).reduce((n,x)=>n+x.qty,0)).toBe(3);
 expect(shared.state.sales.find(x=>x.stockId===stock.id).assignmentHistory).toHaveLength(1);
 await expect(choice).toContainText('近藤 3個');
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();
 await page.locator('.round-stage-jump').getByRole('button',{name:'集金'}).click();
 const row=page.locator('.collection-entry').filter({hasText:'近藤'});
 await expect(row.locator('.collection-split')).toContainText('未収分 2,460円 ／ 今回分 1,350円');
 expect(collections(shared.state,'','',r.id,true).find(x=>x.id==='nishio-edit')?.onsite||0).toBe(0);
 expect(stockRemaining(shared.state,stock)).toBe(0);
 await mobileShots(page,'saved-assignment-corrected');
 await page.locator('.round-stage-jump').getByRole('button',{name:'集金'}).click();
 await expect(page.locator('.stage-4')).not.toHaveClass(/active/);
 await page.locator('.round-stage-jump').getByRole('button',{name:'集金'}).click();
 await expect(row.locator('.collection-split')).toContainText('今回分 1,350円');
 await page.getByRole('button',{name:'集計',exact:true}).click();
 await expect(page.locator('main[data-page="集計"] .report-mode button.selected')).toBeVisible();
 await mobileShots(page,'report-blue-theme');
});


test('11/15レビュー：財政の元請求を残して151円の予定・精算実績を再表示する',async({page,context,browserName})=>{
 const shared={state:preparedState(),revision:0},s=shared.state;
 const r=newRound(s,'2026-10-16',true);r.status='注文確定';s.rounds.push(r);
 const e={id:'fiscal-review',roundId:r.id,date:r.date,name:'おやつ用',test:true,entryMode:'round',
  lines:[{id:'fiscal-apple',name:'りんごデニッシュ',qty:4,used:4,usedConfirmed:true,cost:151}],
  billing:{label:'おやつ用',fiscal:[{lineId:'fiscal-apple',qty:4}],household:[],groups:[]},
  fiscalReceipts:[{id:'original-cash',date:r.date,amount:604}]};
 s.events.push(e);r.eventIds.push(e.id);const original=structuredClone(e);
 await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 await page.locator('.snack-usage > details').filter({has:page.locator('.fiscal-adjustment')}).locator('> summary').click();
 await page.locator('.fiscal-adjustment > summary').click();
 await page.getByLabel('過剰請求した商品').selectOption('fiscal-apple');
 await page.getByLabel('過剰請求の理由').fill('1個分を多く請求したため最終精算');
 await page.getByRole('button',{name:'調整予定を保存',exact:true}).click();
 await expect(page.locator('.fiscal-adjustment')).toContainText('未調整 151円');
 expect(shared.state.events[0].billing).toEqual(original.billing);expect(shared.state.events[0].fiscalReceipts).toEqual(original.fiscalReceipts);
 await page.getByRole('button',{name:'実際の調整を記録'}).click();
 await page.getByLabel('実際に調整した日').fill('2026-11-15');await page.getByLabel('調整方法',{exact:true}).fill('財政との最終精算で相殺');
 await page.getByRole('button',{name:'調整済みとして保存'}).click();
 await expect(page.locator('.fiscal-adjustment')).toContainText('相殺で調整済み');
 await expect(page.getByRole('button',{name:'実際の調整を記録'})).toHaveCount(0);
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await page.locator('.fiscal-adjustment').scrollIntoViewIfNeeded();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/fiscal-adjustment-${browserName}-${width}.png`});}
 await page.reload();await page.locator('.round-list-item').click();await openAfter(page,'おやつの仕分け');
 expect(shared.state.events[0].fiscalAdjustments).toHaveLength(1);expect(shared.state.events[0].fiscalAdjustments[0].settlement.amount).toBe(151);
 expect(shared.state.events[0].billing).toEqual(original.billing);expect(shared.state.events[0].fiscalReceipts).toEqual(original.fiscalReceipts);
});

test('11/15レビュー：過去の手入力売上を全体線に表示し内訳を作らない',async({page,context,browserName})=>{
 const shared={state:preparedState(),revision:0},s=shared.state;
 s.history=[{id:'manual-apr',date:'2026-04-17',revenue:800,cost:500,profit:300,test:false},{id:'manual-aug',date:'2026-08-07',revenue:1200,cost:900,profit:300,test:false}];
 const r=newRound(s,'2026-09-11',false);r.orders.hori={name:'ホリ',quantities:{brown:1}};r.invoice=100;r.status='精算済み';s.rounds.push(r);
 const before=structuredClone(s);await backend(context,shared);await login(page);await nav(page,'集計');
 await page.getByLabel('対象年度（4月〜翌3月）').selectOption('2026');
 const chart=page.getByRole('region',{name:'注文回別の実績推移'});
 await chart.getByRole('combobox',{name:/^金額/}).selectOption('revenue');
  await chart.getByRole('button',{name:/2026-04-17 .*内訳/}).click();await expect(chart.getByRole('status')).toContainText('全体 800円（過去の手入力実績・内訳なし）');
 await chart.getByRole('combobox',{name:/^内訳/}).selectOption('method');await expect(chart.getByRole('status')).toContainText('内訳なし');
  await chart.getByRole('button',{name:/2026-09-11 .*内訳/}).click();await expect(chart.getByRole('status')).toContainText('全体 430円');
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await chart.scrollIntoViewIfNeeded();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/manual-sales-${browserName}-${width}.png`});}
 expect(shared.state).toEqual(before);expect(shared.revision).toBe(0);
});

test('貼り付け：既存商品検索では候補選択だけで注文を変更せず、元文章の包装違いを拒否',async({page,context})=>{
 const s=preparedState(),r=newRound(s,'2026-11-27');s.rounds.push(r);
 for(const [id,name] of [['white-3','天然酵母ハイジの白パン3個'],['white-6','リーン天然酵母ちびハイジの白パン6個'],['milk4','ミルクスティック4本'],['other3','架空の別商品3個']])r.products.push({id,name,category:'パン',price:300,cost:200});
 const shared={state:s,revision:0};await backend(context,shared);await login(page);
 await page.locator('.round-list-item').click();await page.locator('.stage-1 > .stage-trigger').click();
 await page.getByRole('button',{name:'注文内容を貼り付け'}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('textbox',{name:'注文内容',exact:true}).fill('ホリ\nハイジ白パン 3個入り 1');
 await dialog.getByRole('button',{name:'取込内容を確認'}).click();
 await expect(dialog.getByText('保存対象 1行／残る保留・要確認 0行')).toBeVisible();
 await dialog.getByRole('button',{name:'ハイジ白パン 3個入り 1を編集'}).click();
 await dialog.getByRole('button',{name:'すべての商品から探す'}).click();
 await dialog.getByLabel('既存商品を検索').fill('ミルクスティック');
 await expect(dialog.getByRole('button',{name:/ミルクスティック4本.*販売単位/})).toBeDisabled();
 await dialog.getByLabel('既存商品を検索').fill('架空の別商品');
 await dialog.getByRole('button',{name:'架空の別商品3個',exact:true}).click();
 await expect(dialog.locator('.batch-import-name')).toContainText('天然酵母ハイジ');
 await dialog.getByRole('button',{name:'選んだ商品を使用'}).click();
 await expect(dialog.getByRole('alert')).toContainText('元の文章と商品名が大きく異なります');
 await dialog.getByRole('alert').getByRole('button',{name:'取消'}).click();
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 await dialog.getByRole('button',{name:'保存',exact:true}).click();
 expect(shared.state.rounds[0].orders.hori.quantities['white-3']).toBe(1);
 expect(shared.state.rounds[0].orders.hori.quantities['milk4']).toBeUndefined();
});

test('注文安全：確認済み同一商品の個人数量だけを訂正し、3幅で操作できる',async({page,context})=>{
 const s=preparedState(),r=newRound(s,'2026-11-27',true);s.rounds.push(r);
 s.buyers.push({id:'fake-buyer',name:'架空購入者',active:true,fixed:[]});
 r.products.push({id:'fake-old',name:'架空パン(涼) 1個',price:180,cost:150,category:'パン'},{id:'fake-new',name:'架空パン1個',price:210,cost:170,category:'パン'});
 r.orders.hori={name:'ホリ',quantities:{'fake-new':2}};
 r.orders['fake-buyer']={name:'架空購入者',quantities:{'fake-old':1}};
 r.procurementGroups=[{name:'架空パン',primaryId:'fake-new',memberIds:['fake-old','fake-new'],evidence:'架空確認'}];
 const shared={state:s,revision:0};await backend(context,shared);await login(page);await page.locator('.round-list-item').click();await page.locator('.stage-2 > .stage-trigger').click();
 const row=page.locator('.delivery-total-row').filter({hasText:'架空パン'});
 await expect(row).toHaveCount(1);await expect(row).toContainText('3個');
 await row.getByRole('button',{name:'架空パンの注文数量を修正'}).click();
 await row.getByLabel('訂正する注文区分').selectOption('personal');
 await row.getByLabel('購入者',{exact:true}).selectOption('fake-buyer');
 await expect(row.getByText(/現在 1 → 変更後 1/)).toBeVisible();
 await row.getByRole('button',{name:'変更後の注文数量を減らす'}).click();
 await expect(row.getByText('発注合計 3 → 2個')).toBeVisible();
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await row.screenshot({path:`test-results/order-safety-review-${width}.png`});}
 await row.getByRole('button',{name:'注文数量を保存'}).click();
 expect(shared.state.rounds[0].orders['fake-buyer'].quantities['fake-old']).toBe(0);
 expect(shared.state.rounds[0].orders.hori.quantities['fake-new']).toBe(2);
 await expect(row).toContainText('2個');expect(shared.state.stocks).toHaveLength(0);
});

test('注文安全：実績化はテスト専用の既存購入者を明示確認し、保存後も年度集計区分を維持',async({page,context})=>{
 const s=preparedState(),r=newRound(s,'2026-11-27',true);s.rounds.push(r);
 s.buyers.push({id:'fake-buyer',name:'架空購入者',active:false,testOnly:true,fixed:[]},{id:'other-test',name:'別の試験者',active:false,testOnly:true,fixed:[]});
 r.orders['fake-buyer']={name:'架空購入者',quantities:{milk:2}};setSalesOrderQuantities(s,r.id,{milk:1});
 const shared={state:s,revision:0};await backend(context,shared);await login(page);await page.locator('.round-list-item').click();
 await page.getByRole('button',{name:'詳細',exact:true}).click();
 const modal=page.getByRole('dialog');await modal.getByLabel('テスト入力・年度集計から除外').uncheck();
 const save=modal.getByRole('button',{name:'実績に切り替えて保存'});
 await expect(save).toBeDisabled();await expect(modal.getByText('架空購入者',{exact:true})).toBeVisible();
 await modal.getByLabel('全員、実際の購入者であることを確認').check();
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await modal.screenshot({path:`test-results/order-safety-actual-${width}.png`});}
 page.once('dialog',d=>d.accept());await save.click();await expect(modal).toHaveCount(0);
 expect(shared.state.rounds[0].test).toBe(false);
 expect(shared.state.buyers.find(b=>b.id==='fake-buyer')).toMatchObject({active:true,testOnly:false});
 expect(shared.state.buyers.find(b=>b.id==='other-test').testOnly).toBe(true);
 expect(shared.state.stocks[0].test).toBe(false);
 expect(report(shared.state,'2026-04-01','2027-03-31',2026).rows.filter(x=>x.id===r.id)).toHaveLength(1);
 expect(shared.state.collectionEntries).toHaveLength(0);
 await page.reload();await page.locator('.round-list-item').click();await page.getByRole('button',{name:'詳細',exact:true}).click();
 await expect(page.getByRole('dialog').getByLabel('テスト入力・年度集計から除外')).not.toBeChecked();
});

test('注文安全：新規作成を取り消しても次回は実績が初期値で、保存後も区分を維持',async({page,context})=>{
 const s=preparedState(),shared={state:s,revision:0};await backend(context,shared);await login(page);
 await page.getByRole('button',{name:'注文回を作成'}).click();
 const modal=page.getByRole('dialog'),flag=modal.getByLabel('テスト入力（年度実績へ含めない）');
 await flag.check();page.once('dialog',d=>d.accept());await modal.getByRole('button',{name:'閉じる',exact:true}).click();
 await expect(modal).toHaveCount(0);
 await page.getByRole('button',{name:'注文回を作成'}).click();
 await expect(flag).not.toBeChecked();await expect(modal.getByText('実際の注文回を作成します（年度集計の対象）')).toBeVisible();
 await modal.getByLabel('納品予定日').fill('2027-01-15');
 await modal.getByRole('button',{name:'この納品日で注文を始める'}).click();
 await expect(modal).toHaveCount(0);
 expect(shared.state.rounds.find(x=>x.date==='2027-01-15').test).toBe(false);
 await expect(page.getByText('実績・年度集計対象',{exact:true})).toBeVisible();
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2027/01/15'}).click();
 await expect(page.getByText('実績・年度集計対象',{exact:true})).toBeVisible();
});
