import {test,expect} from '@playwright/test';
import {createDemoServer} from '../../portal/local-server.js';
test('専用注文ページ：購入者と係を分離、3幅で受付・変更・取り込み・発注済み保護',async({page,context,browserName})=>{
 test.setTimeout(120000);
 for(const width of [320,375,430]){
  const d=createDemoServer();await new Promise(r=>d.server.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+d.server.address().port;
  try{
   await page.setViewportSize({width,height:812});await page.goto(url);
   await expect(page.locator('#categories details[open]')).toHaveCount(0);
   await page.screenshot({path:`design-review/portal-${browserName}-${width}-start.png`,animations:'disabled'});
   await page.locator('#name').fill('購入者A');
   await page.locator('summary').filter({hasText:'パンの注文'}).click();
   await page.getByRole('button',{name:'ハイジの白パン 3個入りを増やす'}).click();
   await expect(page.locator('#total')).toHaveText('370円');
   await page.screenshot({path:`design-review/portal-${browserName}-${width}-expanded.png`,fullPage:true,animations:'disabled'});
   await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.reload();await expect(page.locator('#name')).toHaveValue('購入者A');await expect(page.locator('#total')).toHaveText('370円');
   await page.locator('summary').filter({hasText:'焼き菓子の注文'}).click();
   await page.getByRole('button',{name:'バタークッキー 60gを増やす'}).click();
   await expect(page.locator('#total')).toHaveText('790円');await page.locator('#send').click();await expect(page.locator('#receipt')).toContainText('受付済み');
   const staff=await context.newPage();await staff.setViewportSize({width,height:812});await staff.goto(url+'/staff');
   await staff.locator('#key').fill(d.token);await staff.locator('#load').click();await expect(staff.locator('#staff-content')).toBeVisible();
   await staff.locator('#status .staff-row').filter({hasText:'焼き菓子'}).getByRole('button',{name:'受付終了（試作）'}).click();
   await expect(staff.locator('#category')).toHaveValue('sweets');await staff.locator('#preview').click();await expect(staff.locator('#preview-result')).toContainText('保留 0回答');
   await staff.screenshot({path:`design-review/portal-${browserName}-${width}-staff.png`,fullPage:true,animations:'disabled'});
   await staff.locator('#import').click();await expect(staff.locator('#message')).toContainText('取り込みました');await staff.locator('#sent').click();await expect(staff.locator('#status')).toContainText('送信済み');
   await page.reload();await expect(page.locator('summary').filter({hasText:'焼き菓子の注文'})).toContainText('発注済み');
   await page.locator('summary').filter({hasText:'パンの注文'}).click();await page.getByRole('button',{name:'ハイジの白パン 3個入りを増やす'}).click();await page.locator('#send').click();await expect(page.locator('#receipt')).toContainText('変更 2 回目');
   await staff.close();
   expect(d.read().state.rounds[0].orders['sample-a'].quantities.cookie).toBe(1);
  }finally{d.close();}
 }
});
test('本人確認用HTML：ファイルを開いて購入者/係の架空データ操作',async({page,browserName})=>{
 const {execFileSync}=await import('node:child_process');const {mkdtempSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {pathToFileURL}=await import('node:url');
 const folder=mkdtempSync(join(tmpdir(),'wappan-portal-')),file=join(folder,'review.html');
 try{
  execFileSync(process.execPath,['portal/build-review.mjs',file]);
  await page.goto(pathToFileURL(file).href);await expect(page.locator('#date')).toContainText('2027/01/29');
  await page.locator('#name').fill('購入者B');await page.locator('summary').filter({hasText:'パンの注文'}).click();
  await page.getByRole('button',{name:'メロンパン 1個を増やす'}).click();await page.locator('#send').click();await expect(page.locator('#receipt')).toContainText('受付済み');
  await page.locator('#switch-review').click();await expect(page.locator('#key')).toHaveValue('demo');await page.locator('#load').click();await expect(page.locator('#staff-content')).toBeVisible();
  await page.locator('#status .staff-row').filter({hasText:'パン：'}).getByRole('button',{name:'受付終了（試作）'}).click();await page.locator('#preview').click();await expect(page.locator('#preview-result')).toContainText('購入者B');
  await page.screenshot({path:`design-review/portal-${browserName}-offline-staff.png`,fullPage:true});
 }finally{rmSync(folder,{recursive:true,force:true});}
});
