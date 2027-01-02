import {test,expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {backend,login,nav,preparedState} from './workflow-helpers.js';
import {newRound} from '../../src/domain.js';
import {roundProgress} from '../../src/round-progress.js';
const cssSelector='style[data-vite-dev-id$="/src/style.css"]';
const base=process.env.WAPPAN_REVIEW_BASE||'264bd192c8ee545d127bef8c55fecc7974c037a7';
test('明るい業務配色：実画面3幅、一覧右側の専用領域、表紙保護、集金三色保持',async({page,context,browserName})=>{
 test.setTimeout(160000);
 const s=preparedState();const r=newRound(s,'2026-09-11'),r2=newRound(s,'2026-10-16');
 s.buyers=[{id:'a',name:'購入者A',kana:'あ',active:true,fixed:[]},{id:'b',name:'購入者B',kana:'い',active:true,fixed:[]}];
 r.orders={b:{name:'購入者B',quantities:{brown:1}}};r2.orders={a:{name:'購入者A',quantities:{brown:1}},b:{name:'購入者B',quantities:{brown:1}}};
 for(const x of [r,r2]){x.status='納品済み';x.planned=structuredClone(x.orders);x.invoice=100;x.shortageConfirmation='none';x.shortageReviewComplete=true;}
 s.rounds.push(r,r2);
 expect(roundProgress(s,r2).status).toBe('集金中');
 const shared={state:s,revision:0},before=structuredClone(s),oldCss=execFileSync('git',['show',base+':src/style.css'],{encoding:'utf8'}).replaceAll('./assets/','/src/assets/');
 await backend(context,shared);await page.goto('/');
 const sheet=page.locator(cssSelector),next=await sheet.textContent();
 const capture=async(name,width)=>{
  for(const [label,css] of [['before',oldCss],['after',next]]){
   await sheet.evaluate((el,css)=>el.textContent=css,css);
   await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.screenshot({path:`design-review/bright-${browserName}-${width}-${name}-${label}.png`,fullPage:name==='cover'||name==='collection',animations:'disabled'});
  }
 };
 for(const width of [320,375,430]){await page.setViewportSize({width,height:812});await capture('cover',width);}
 await login(page);
 for(const width of [320,375,430]){
  await page.setViewportSize({width,height:812});await capture('home',width);
  const metrics=await page.locator('.round-list-shell').evaluateAll(rows=>rows.map(row=>{
   const bounds=e=>e.getBoundingClientRect(),tag=bounds(row.querySelector('.tag')),arrow=bounds(row.querySelector('.round-open')),action=row.querySelector('summary'),a=action?bounds(action):null;
   return {tagGap:arrow.left-tag.right,actionGap:a?arrow.left-a.right:null,actionHeight:a?.height,arrowRight:bounds(row).right-arrow.right,flat:['::before','::after'].every(p=>{const c=getComputedStyle(row.querySelector('button'),p);return c.backgroundImage==='none'&&c.clipPath==='none'&&c.maskImage==='none';})};
  }));
  expect(metrics.length).toBe(2);for(const m of metrics){expect(m.tagGap).toBeGreaterThanOrEqual(8);expect(m.actionGap).toBeGreaterThanOrEqual(8);expect(m.actionHeight).toBeGreaterThanOrEqual(36);expect(m.flat).toBe(true);}
  expect(metrics[0].arrowRight).toBe(metrics[1].arrowRight);
  await page.locator('.round-list-shell').first().locator('summary').click();
  await expect(page.getByRole('button',{name:'未収を残して今回分を終了'}).first()).toBeVisible();
  await page.locator('.round-list-shell').first().locator('summary').click();
  await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();
  for(const n of [1,2,3,4]){
   const stage=page.locator(`.stage-${n} > .stage-trigger`);await stage.click();
   await stage.scrollIntoViewIfNeeded();
   await capture(n===4?'collection':`stage-${n}`,width);
   if(n===4){for(const [sel,expected] of [['.pay-full','rgb(230, 0, 18)'],['.pay-past','rgb(255, 128, 137)'],['.pay-current','rgb(255, 224, 227)']]){
     const b=page.locator(sel).first();await expect(b).toBeVisible();expect(await b.evaluate(e=>getComputedStyle(e).backgroundColor)).toBe(expected);
   }}
   await stage.click();
  }
  await page.getByRole('button',{name:'‹ 注文一覧へ'}).click();
  for(const name of ['集計','設定','ヘルプ']){await nav(page,name);await capture(name,width);await nav(page,'業務');}
 }
 expect(shared.revision).toBe(0);expect(shared.state).toEqual(before);
});
