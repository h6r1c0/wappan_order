import {test,expect} from '@playwright/test';
import {initialState,newRound,validate} from '../../src/domain.js';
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
