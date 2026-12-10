import {test,expect} from '@playwright/test';
import {initialState,newRound,validate,collectionDueItems} from '../../src/domain.js';
import {backend,login} from './workflow-helpers.js';

test('375px：後の注文回の集金から元のおやつ請求へ戻り、別の未収を変更しない',async({page,context})=>{
 await page.setViewportSize({width:375,height:812});
 const state=initialState(),old=newRound(state,'2026-10-16',true),later=newRound(state,'2026-10-30',true);
 state.rounds.push(old,later);
 old.status='納品済み';old.shortageConfirmation='none';later.status='納品済み';later.shortageConfirmation='none';
 const event={id:'snack-origin',roundId:old.id,date:old.date,name:'おやつ用',test:true,entryMode:'round',lines:[{id:'snack-line',name:'おやつ',qty:1,used:1,cost:50}],billing:{label:'おやつ用',fiscal:[],household:[{buyerId:'hori',lineId:'snack-line',qty:1,unitPrice:100}],groups:[]}};
 state.events.push(event);old.eventIds.push(event.id);
 state.receivableItems.push({id:'old-claim',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'過去の未収'});
 validate(state);const shared={state,revision:0};
 await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();
 await page.locator('.stage-4 > .stage-trigger').click();
 const row=page.locator('.collection-entry[data-buyer="hori"]');
 await row.locator('.collection-open').click();
 await row.getByRole('button',{name:'請求・過去の履歴を調べる ›'}).click();
 await row.getByRole('button',{name:'2026-10-16のおやつ請求を確認・訂正 ›'}).click();
 await expect(page.locator('#snack-after-work')).toHaveAttribute('open','');
 await expect(page.locator('[data-snack-event="snack-origin"] .snack-billing')).toBeVisible();
 expect(shared.state.receivableItems.find(x=>x.id==='old-claim').amount).toBe(1670);
 expect(shared.state.collectionEntries).toHaveLength(0);
});

test('375px：実受取額の訂正で元請求1000円と預かり100円を一度に保存し、7月未収を維持',async({page,context})=>{
 await page.setViewportSize({width:375,height:812});
 const state=initialState(),sep=newRound(state,'2026-09-11',false),old=newRound(state,'2026-10-16',true),later=newRound(state,'2026-10-30',true);
 state.rounds.push(sep,old,later);sep.collectionLive=true;old.collectionLive=true;
 for(const [r,price] of [[sep,1650],[old,1000],[later,1500]]){r.status='納品済み';r.shortageConfirmation='none';r.orders.hori={name:'堀',quantities:{brown:1}};r.products.find(p=>p.id==='brown').price=price;}
 state.receivableItems.push({id:'july',kind:'opening',buyerId:'hori',date:'2026-07-24',amount:1670,reason:'未払い / 未受取',note:'7月分未収'});
 state.collectionEntries.push({id:'sep-cash',roundId:sep.id,buyerId:'hori',date:'2026-10-23',received:1650,adjustment:0,reason:'一部しか受け取っていない',note:'9月分'},
  {id:'later-cash',roundId:later.id,buyerId:'hori',date:'2026-11-29',received:1500,adjustment:0,itemId:`round:${later.id}:hori`,reason:'一部しか受け取っていない',note:'10月30日分'},
  {id:'old-cash',roundId:later.id,buyerId:'hori',date:'2026-11-29',received:1000,adjustment:0,itemId:`round:${old.id}:hori`,reason:'全額受取',note:'10月16日分'});
 (state.collectionAllocations??=[]).push({id:'sep-allocation',entryId:'sep-cash',roundId:sep.id,buyerId:'hori',parts:[{itemId:`round:${sep.id}:hori`,amount:1650}],held:0,heldPurpose:'credit',reason:'9月分'});
 validate(state);const shared={state,revision:0};
 await backend(context,shared);await login(page);
 await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();
 await page.locator('.stage-4 > .stage-trigger').click();
 const row=page.locator('.collection-entry[data-buyer="hori"]');await row.locator('.collection-open').click();
 await expect(row).toContainText('2026-07-24');
 await row.getByRole('button',{name:'請求・過去の履歴を調べる ›'}).click();
 await row.locator('.collection-history').filter({hasText:'実際受取 1,000円'}).getByRole('button',{name:'この記録を確認・訂正 ›'}).click();
 await row.getByLabel('履歴の訂正理由').selectOption('受取金額を間違えた');
 await row.getByLabel('訂正後の実際受取額').fill('1100');
 await expect(row).toContainText('元の請求先へ 1,000円 を充当し、残り 100円');
 await row.getByLabel('訂正後に残る現金の扱い').selectOption('credit');
 await row.getByRole('button',{name:'対象記録の訂正を保存'}).click();
 await expect.poll(()=>shared.state.collectionCorrections?.filter(x=>x.targetId==='old-cash').length||0).toBe(1);
 const due=collectionDueItems(shared.state,later.id,'hori');
 expect(due.items.find(x=>x.id==='july').balance).toBe(1670);
 expect(due.items.find(x=>x.roundId===old.id).balance).toBe(0);
 expect(shared.state.collectionAllocations.find(x=>x.entryId==='sep-cash').parts[0].amount).toBe(1650);
 await page.reload();await page.locator('.round-list-item').filter({hasText:'2026/10/30'}).click();await page.locator('.stage-4 > .stage-trigger').click();
 await row.locator('.collection-open').click();await expect(row.locator('.cash-totals')).toContainText('100円');
 const summary=row.locator('.collection-totals');
 await expect(summary).toContainText('今回請求 1,500円');
 await expect(summary).toContainText('過去未収 1,670円');
 await expect(summary.locator('.collection-charge-lines').last()).toContainText('2026-07-24 導入前未収 1,670円');
 await expect(summary).toContainText(/未充当・預かり\s*100円/);
 await expect(summary).toContainText(/今集金する額\s*1,670円/);
 for(const width of [320,375,430,1280]){await page.setViewportSize({width,height:812});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:`test-results/collection-clarity-${width}.png`,fullPage:true});}
 expect(shared.state.receivableItems.find(x=>x.id==='july').amount).toBe(1670);
});
