import {test,expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {backend,login,nav,preparedState} from './workflow-helpers.js';
import {newRound} from '../../src/domain.js';

// Published main before this appearance-only change, not an imagined mock.
const base='a4e1831a9d2c6c5d9bcc452914894507fb9d159c';
const widths=[320,375,430];
const palette={
 'pay-full':['rgb(230, 0, 18)','rgb(255, 255, 255)'],
 'pay-past':['rgb(255, 128, 137)','rgb(101, 0, 9)'],
 'pay-current':['rgb(255, 224, 227)','rgb(192, 0, 16)'],
};
const cssSelector='style[data-vite-dev-id$="/src/style.css"]';
const baseCss=()=>execFileSync('git',['show',base+':src/style.css'],{encoding:'utf8'}).replaceAll('./assets/','/src/assets/');
async function settle(page){
 await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].map(image=>image.decode().catch(()=>{})));await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
}
async function snapshot(page,engine,width,name,oldCss,cover=false){
 const sheet=page.locator(cssSelector);await expect(sheet).toHaveCount(1);
 const current=await sheet.textContent();
 // Preload the actual old assets before capturing the same screen.
 await page.evaluate(async css=>{const urls=[...css.matchAll(/url\(['"]?(\/src\/assets\/[^'")]+)['"]?\)/g)].map(m=>m[1]);await Promise.all([...new Set(urls)].map(async url=>{const image=new Image();image.src=url;await image.decode();}));},oldCss);
 const capture=async label=>{
  await settle(page);
  const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
  expect(size.scroll).toBeLessThanOrEqual(size.width);
  const metrics=await page.evaluate(cover=>{const targets=cover?['.login-brand','.school-logo','.login input','.login form > .button']:['.collection-pay'];return targets.flatMap(selector=>[...document.querySelectorAll(selector)].map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)];}));},cover);
  await page.screenshot({path:`design-review/flat-${engine}-${width}-${name}-${label}.png`,fullPage:cover||name==='collection',animations:'disabled'});
  if(name==='collection'){
   const full=page.locator('.collection-quick-actions').filter({has:page.locator('.pay-full')}).first();
   const split=page.locator('.collection-quick-actions').filter({has:page.locator('.pay-past')}).filter({has:page.locator('.pay-current')}).first();
   await full.screenshot({path:`design-review/flat-${engine}-${width}-full-${label}.png`,animations:'disabled'});
   await split.screenshot({path:`design-review/flat-${engine}-${width}-split-${label}.png`,animations:'disabled'});
  }
  return metrics;
 };
 let previous;
 try{
  await sheet.evaluate((el,css)=>el.textContent=css,oldCss);previous=await capture('before');
 }finally{await sheet.evaluate((el,css)=>el.textContent=css,current);}
 const next=await capture('after');
 expect(next).toEqual(previous);
}
async function flat(page){
 const textures=await page.evaluate(()=>{
  const out=[];
  for(const e of document.querySelectorAll('main *,nav *,header *')){
   if(!e.getClientRects().length)continue;
   for(const pseudo of [null,'::before','::after']){
    const c=getComputedStyle(e,pseudo);
    if(pseudo&&['none','normal'].includes(c.content))continue;
    if(/pencil\/(?:green|blue|orange|red)|crayon-|data:image\/svg\+xml/.test(c.backgroundImage+' '+c.maskImage))
      out.push(e.className+' '+pseudo);
   }
  }
  return out;
 });
 expect(textures).toEqual([]);
}
function fixture(){
 const s=preparedState(),old=newRound(s,'2026-09-11'),r=newRound(s,'2026-10-16');
 s.buyers=[{id:'a',name:'購入者A',kana:'あ',active:true,fixed:[]},{id:'b',name:'購入者B',kana:'い',active:true,fixed:[]}];
 r.products.find(p=>p.id==='brown').price=2460;r.orders.a={name:'購入者A',quantities:{brown:1}};
 r.orders.b={name:'購入者B',quantities:{brown:1}};
 s.rounds.push(old,r);
 s.receivableItems=[{id:'old-claim',kind:'opening',buyerId:'b',date:old.date,roundId:old.id,amount:2720,reason:'過去未収',note:'過去の未収'}];
 return {state:s,revision:0};
}
test('単色化：公開版との表紙・集金・各業務比較、3幅・状態色・操作保全',async({page,context,browserName})=>{
 test.setTimeout(180000);
 const oldCss=baseCss(),shared=fixture(),before=structuredClone(shared.state);
 await backend(context,shared);await page.goto('/');
 for(const width of widths){
  await page.setViewportSize({width,height:812});
  await expect(page.locator('.login-brand')).toBeVisible();
  await expect(page.getByRole('button',{name:'ログイン',exact:true})).toBeVisible();
  expect(await page.locator('#root').evaluate(e=>getComputedStyle(e,'::before').borderImageSource)).toContain('crayon-background');
  expect(await page.getByRole('button',{name:'ログイン',exact:true}).evaluate(e=>getComputedStyle(e).backgroundImage)).toContain('green-deep');
  await snapshot(page,browserName,width,'cover',oldCss,true);
 }
 await login(page);
 for(const width of widths){
  await page.setViewportSize({width,height:812});
  await flat(page);await snapshot(page,browserName,width,'home',oldCss);
  await page.locator('.round-list-item').filter({hasText:'2026/10/16'}).click();
  for(const n of [1,2,3,4]){
   const stage=page.locator(`.stage-${n} > .stage-trigger`);
   await stage.click();await flat(page);
   if(n===4){
    const full=page.locator('.collection-pay.pay-full').first();
    const past=page.locator('.collection-pay.pay-past').first();
    const current=page.locator('.collection-pay.pay-current').first();
    for(const [pay,button] of [['pay-full',full],['pay-past',past],['pay-current',current]]){
     await expect(button).toBeEnabled();
     const c=await button.evaluate(e=>{const x=getComputedStyle(e);return {colors:[x.backgroundColor,x.color],texture:x.backgroundImage,opacity:x.opacity,height:e.getBoundingClientRect().height,shadow:x.boxShadow};});
     expect(c.colors).toEqual(palette[pay]);expect(c.texture).toBe('none');expect(c.opacity).toBe('1');expect(c.height).toBeGreaterThanOrEqual(42);
     if(pay!=='pay-full')expect(c.shadow).not.toBe('none');
    }
    await full.scrollIntoViewIfNeeded();
    await snapshot(page,browserName,width,'collection',oldCss);
    // Check real disabled styling without dispatching a payment.
    await current.evaluate(e=>e.disabled=true);
    expect(await current.evaluate(e=>getComputedStyle(e).opacity)).toBe('0.5');
    await current.evaluate(e=>e.disabled=false);
   }else{
    await stage.scrollIntoViewIfNeeded();await snapshot(page,browserName,width,`stage-${n}`,oldCss);
   }
   await stage.click();
  }
  await page.getByRole('button',{name:'‹ 注文一覧へ'}).click();
  for(const name of ['集計','設定','ヘルプ']){
   await nav(page,name);await flat(page);await snapshot(page,browserName,width,name,oldCss);await nav(page,'業務');
  }
 }
 expect(shared.revision).toBe(0);expect(shared.state).toEqual(before);
});
