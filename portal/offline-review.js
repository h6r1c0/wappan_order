// Offline, owner-only review artifact. No external connection; this is NOT an
// authenticated service. The HTTP/SQLite adapter is tested separately.
import {fixture} from './fixture.js';
import {categoryState,invitation} from './catalog.js';
import {submit,responseBatch,ownReceipt} from './protocol.js';
import {previewBatch,applyBatch,faxPreview} from './import.js';
import {planDispatch,recordDispatch} from '../src/supplier-order.js';
if(!crypto.randomUUID)crypto.randomUUID=()=>{const a=crypto.getRandomValues(new Uint8Array(16));a[6]=(a[6]&15)|64;a[8]=(a[8]&63)|128;const h=Array.from(a,x=>x.toString(16).padStart(2,'0')).join('');return h.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');};
const key='wappan-offline-fixture-20270102';let memory=fixture();
function read(){try{return JSON.parse(localStorage.getItem(key))||structuredClone(memory);}catch{return structuredClone(memory);}}
function write(d){memory=d;try{localStorage.setItem(key,JSON.stringify(d));}catch{}}
const catalog=d=>({...d.portal.catalog,categories:d.portal.catalog.categories.map(c=>({...c,status:categoryState(c,d.now)}))});
const staffView=d=>({catalog:catalog(d),revision:d.revision,now:d.now,buyers:d.state.buyers.map(b=>({id:b.id,name:b.name})),orders:d.state.rounds[0].orders,imports:d.state.portalImports||[],fax:faxPreview(d.state,d.state.rounds[0]),invitation:invitation([d.portal.catalog],{now:d.now,urlFor:()=> '（承認後の専用URL）'}),dispatches:d.state.supplierDispatches});
globalThis.fetch=async(path,opts={})=>{
 const d=read(),b=opts.body?JSON.parse(opts.body):null,auth=opts.headers?.Authorization?.replace(/^Bearer /,'')||'';
 let value;try{
  if(path==='/api/catalog')value=catalog(d);
  else if(path==='/api/order'){value=submit(d.portal,b,auth,d.now);write(d);}
  else if(path.startsWith('/api/order/'))value=ownReceipt(d.portal,path.split('/').at(-1),auth);
  else if(path.startsWith('/api/staff')){
   if(auth!=='demo')throw Error('試作の係キーは demo です');
   if(path==='/api/staff')value=staffView(d);
   else if(path.endsWith('/deadline')){if(b.revision!==d.revision)throw Error('再確認してください');const c=d.portal.catalog.categories.find(x=>x.id===b.category);if(!c||categoryState(c,d.now)!=='open'||!/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')||!Number.isFinite(Date.parse(b.date))||b.date>d.portal.catalog.date)throw Error('変更可能な締切を確認してください');c.closesAt=b.date+c.closesAt.slice(10);c.date=b.date;d.state.rounds[0].orderDeadlines={...d.state.rounds[0].orderDeadlines,[c.id]:b.date};d.portal.catalog.version++;d.revision++;write(d);value=staffView(d);}
   else if(path.endsWith('/close')){const c=d.portal.catalog.categories.find(x=>x.id===b.category);if(!c||c.sent)throw Error('区分を確認してください');c.closed=true;d.portal.catalog.version++;d.revision++;write(d);value=staffView(d);}
   else if(path.endsWith('/preview')||path.endsWith('/import')){
    const batch=responseBatch(d.portal,b.category,d.now),options={...b.options,fixed:d.fixed},p=previewBatch(d.state,batch,d.portal.catalog,options);
    if(path.endsWith('/preview'))value={revision:d.revision,preview:p};
    else{if(b.revision!==d.revision)throw Error('再確認してください');d.state=applyBatch(d.state,batch,d.portal.catalog,options,b.preview);if(p.proposals.length)d.revision++;write(d);value=staffView(d);}
   }else if(path.endsWith('/sent')){
    const c=d.portal.catalog.categories.find(x=>x.id===b.category);if(!c||categoryState(c,d.now)!=='closed')throw Error('先に受付終了してください');
    const batch=responseBatch(d.portal,c.id,d.now);if(batch.responses.some(x=>!d.state.portalImports?.some(y=>y.orderId===x.orderId&&y.category===c.id&&JSON.stringify(y.section)===JSON.stringify(x.section))))throw Error('未取り込みの回答があります');
    if(d.state.portalImports?.some(y=>y.category===c.id&&y.wishes.some(w=>!y.applied[w.id])))throw Error('未確認の掲載外希望があります');
    const r=d.state.rounds[0],plan=planDispatch(d.state,r,d.state.supplierTemplates.find(t=>t.kind===c.id));if(plan.issues.length)throw Error(plan.issues.join('、'));
    recordDispatch(d.state,{id:crypto.randomUUID(),roundId:r.id,kind:c.id,sentAt:new Date(d.now).toISOString(),lines:plan.lines.map(x=>({productId:x.id,name:x.name,qty:x.qty,slicedQty:x.slicedQty||0})),pdf:'架空送信記録',issues:[]});c.sent=true;d.portal.catalog.version++;d.revision++;write(d);value=staffView(d);
   }else throw Error('見つかりません');
  }else throw Error('見つかりません');
  return {ok:true,json:async()=>value};
 }catch(e){return {ok:false,json:async()=>({error:e.message})};}
};
const staff=location.hash==='#staff';
document.body.dataset.mode=staff?'staff':'buyer';document.getElementById('review-root').innerHTML=document.getElementById(staff?'staff-template':'buyer-template').innerHTML;
if(staff)document.getElementById('key').value='demo';
document.getElementById('switch-review').textContent=staff?'購入者画面へ':'係の試作画面へ';
document.getElementById('switch-review').href=staff?'#buyer':'#staff';
window.addEventListener('hashchange',()=>location.reload());
document.getElementById('reset-review').onclick=()=>{if(confirm('この試作内の入力だけを消して最初から始めますか？')){try{localStorage.removeItem(key);localStorage.removeItem('wappan-demo:demo-catalog');localStorage.removeItem('wappan-demo-name');}catch{}location.hash='#buyer';location.reload();}};
import('./ui.js');
