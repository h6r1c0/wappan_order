import {test,expect} from '@playwright/test';
import {initialState,newRound,validate} from '../../src/domain.js';
import {backend,login} from './workflow-helpers.js';

function rounds(){
 const state=initialState(),sep=newRound(state,'2026-09-11',false),oct=newRound(state,'2026-10-16',true),later=newRound(state,'2026-10-30',true);
 state.rounds.push(sep,oct,later);sep.collectionLive=true;oct.collectionLive=true;
 for(const r of [sep,oct,later]){r.status='納品済み';r.shortageConfirmation='none';r.invoice=100;r.products=[{id:'brown',name:'黒糖ブレッド',price:100,cost:null}];}
 return {state,sep,oct,later};
}
function bill(r,id,amount){r.products[0].price=amount;r.orders[id]={name:id,quantities:{brown:1}};}
function receipt(state,r,id,amount,target){
 const entry={id:`cash-${state.collectionEntries.length}`,roundId:r.id,buyerId:id,date:r.date,received:amount,adjustment:0,note:'実際の受取',reason:'一部しか受け取っていない',...(target?{itemId:target}:{})};
 state.collectionEntries.push(entry);return entry;
}
async function open(page,name){
 await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();
 await page.locator('.stage-4 > .stage-trigger').click();
 const row=page.locator(`.collection-entry[data-buyer="${name}"]`);
 if(!await row.locator('.collection-open').isVisible())
  await page.getByText(/受取済み・過去分の登録/).click();
 await row.locator('.collection-open').click();
 return row;
}
test('余語型：精算済み9月を通常受取から外し、10月分と7月未収・預かりを見せる',async({page,context})=>{
 const {state,sep,oct,later}=rounds();bill(sep,'hori',1650);bill(oct,'hori',1000);bill(later,'hori',1500);
 oct.orders.asano={name:'浅野',quantities:{brown:1}};
 state.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'7月分未収'});
 receipt(state,sep,'hori',1650,`round:${sep.id}:hori`);
 receipt(state,later,'hori',1500,`round:${later.id}:hori`);
 const cash=receipt(state,later,'hori',1100,`round:${oct.id}:hori`);
 state.collectionAllocations=[{id:'allocation',entryId:cash.id,roundId:later.id,buyerId:'hori',parts:[{itemId:`round:${oct.id}:hori`,amount:1000}],held:100,heldPurpose:'credit',reason:'請求訂正'}];
 validate(state);await backend(context,{state,revision:0});await login(page);
 const row=await open(page,'hori');
 await expect(row.locator('.cash-totals')).toContainText('今回扱う注文回の受取');
 await expect(row.locator('.cash-totals')).toContainText('2,600円');
 await expect(row.locator('.cash-totals')).toContainText('2,500円');
 await expect(row.locator('.cash-totals')).toContainText('100円');
 await expect(row.locator('.receipt-cash > details').filter({hasText:'受取 1,100円'})).toHaveAttribute('open',/.*/);
 await expect(row).toContainText('2026-07-24');
 await row.locator('.cash-history > summary').click();
 await expect(row.locator('.cash-history')).toContainText('全期間の受取 4,250円');
 await page.reload();
 const reloaded=await open(page,'hori');
 await expect(reloaded.locator('.cash-totals')).toContainText('2,600円');
 await expect(reloaded).toContainText('2026-07-24');
 for(const width of [320,375,430,1280]){await page.setViewportSize({width,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);}
 await page.screenshot({path:'test-results/collection-cash-view-yogo.png',fullPage:true});
});
test('佐々木型：9月の受取を別に置き、10月16日の預かり50円と実受取1170円を示す',async({page,context})=>{
 const {state,sep,oct,later}=rounds();bill(sep,'hori',1020);bill(oct,'hori',1220);bill(later,'hori',380);
 oct.orders.asano={name:'浅野',quantities:{brown:1}};
 const old=receipt(state,sep,'hori',1070);
 state.collectionAllocations=[{id:'allocation',entryId:old.id,roundId:sep.id,buyerId:'hori',parts:[{itemId:`round:${sep.id}:hori`,amount:1020},{itemId:`round:${oct.id}:hori`,amount:50}],held:0,heldPurpose:'credit',reason:'預かり充当'}];
 receipt(state,oct,'hori',1170,`round:${oct.id}:hori`).date='2026-12-10';
 validate(state);await backend(context,{state,revision:0});await login(page);
 const row=await open(page,'hori');
 const breakdown=row.locator('.cash-breakdown');
 await expect(row.locator('.cash-totals')).toContainText('1,170円');
 await expect(breakdown).toContainText('商品購入・当初請求額1,220円');
 await expect(breakdown).toContainText('前回の預かりから充当−50円');
 await expect(breakdown).toContainText('差引請求額1,170円');
 await expect(breakdown).toContainText('現金受取済み1,170円');
 await expect(breakdown).toContainText('未収0円');
 await row.locator('.cash-history > summary').click();
 await expect(row.locator('.cash-history')).toContainText('全期間の受取 2,240円');
 await page.reload();
 const reloaded=await open(page,'hori');
 await expect(reloaded.locator('.cash-breakdown')).toContainText('差引請求額1,170円');
 await expect(reloaded.locator('.cash-totals')).toContainText('1,170円');
 await page.screenshot({path:'test-results/collection-cash-view-sasaki.png',fullPage:true});
});
test('通常の受取は要約だけを表示し、詳細な充当操作は必要時に開く',async({page,context})=>{
 const {state,later}=rounds();bill(later,'hori',380);
 receipt(state,later,'hori',380,`round:${later.id}:hori`);
 validate(state);await backend(context,{state,revision:0});await login(page);
 const row=await open(page,'hori');
 await expect(row.locator('.cash-totals')).toContainText('380円');
 await expect(row.locator('.cash-breakdown')).toHaveCount(0);
 const record=row.locator('.receipt-cash > details').first();
 await expect(record).not.toHaveAttribute('open',/.*/);
 await record.locator('summary').click();
 await expect(record.getByRole('button',{name:'この現金を請求へ充当・残額を指定'})).toBeVisible();
});
test('精算済み過去回の預かりは今回の受取に含めず、同じ画面から充当できる',async({page,context})=>{
 const {state,sep,later}=rounds();bill(sep,'hori',100);bill(later,'hori',80);
 const old=receipt(state,sep,'hori',150);
 state.collectionAllocations=[{id:'old-allocation',entryId:old.id,roundId:sep.id,buyerId:'hori',parts:[{itemId:`round:${sep.id}:hori`,amount:100}],held:50,heldPurpose:'credit',reason:'余剰を預かる'}];
 validate(state);await backend(context,{state,revision:0});await login(page);
 const row=await open(page,'hori');
 await expect(row.locator('.cash-totals')).toContainText('今回扱う注文回の受取0円');
 await expect(row.locator('.cash-totals')).toContainText('未充当・預かり50円');
 const pending=row.locator('.receipt-cash > details').filter({hasText:'過去の受取（今回合計の対象外）'});
 await expect(pending).toHaveAttribute('open',/.*/);
 await pending.getByRole('button',{name:'この現金を請求へ充当・残額を指定'}).click();
 await expect(row.locator('.fact-confirmation')).toContainText('2026-10-30の請求へ充当');
 await page.reload();
 const reloaded=await open(page,'hori');
 await expect(reloaded.locator('.cash-totals')).toContainText('未充当・預かり50円');
});
