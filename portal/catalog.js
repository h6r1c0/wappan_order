// Staff-side allowlist projection. Never serialize the workspace or a buyer list.
import {faxProducts,price,productAvailable} from '../src/domain.js';
import {deadlines,supplierSettings,supplierTemplateAvailable,productKey,packSpec,shortDate} from '../src/supplier-order.js';
const normalId=p=>p.category==='焼き菓子'?'sweets':'bread';
const clean=p=>String(p.sourceName||p.name);
const pack=p=>packSpec(clean(p));
const same=(a,b)=>JSON.stringify(pack(a))===JSON.stringify(pack(b));
const money=p=>Object.hasOwn(p,'price')?p.price:price(p);
export function categoryState(category,now=Date.now()){
 // Dates and times are explicitly Japan time. A date-only deadline is a
 // provisional end-of-day policy; staff must confirm before activation.
 if(category.sent)return 'sent';
 if(category.closed||now>=Date.parse(category.closesAt))return 'closed';
 return 'open';
}
export function makeCatalog(state,round,{catalogId,version,exceptionProducts={},specialOnlyIds=[],closeTimes={},now=Date.now()}={}){
 if(!catalogId||!Number.isSafeInteger(version)||version<1||!round||round.status!=='入力中')throw Error('受付対象を確認してください');
 const d=deadlines(round,supplierSettings(state));
 const categories=[{id:'bread',label:'パン',date:d.bread},{id:'sweets',label:'焼き菓子',date:d.sweets}];
 const used=new Set();for(const [i,x] of d.exceptions.entries()){
  const ids=exceptionProducts[i];if(!Array.isArray(ids)||!ids.length||ids.some(id=>used.has(id)||!round.products.some(p=>p.id===id)))throw Error('別締切の商品を確認してください');
  ids.forEach(id=>used.add(id));categories.push({id:'event-'+i,label:x.label,date:x.date,ids});
 }
 const masters=new Map(state.products.map(p=>[p.id,p]));
 const products=[];
 const eligible=p=>!p.retiredDuplicate&&!p.testOnly&&!p.discontinued&&p.active!==false;
 const candidates=faxProducts([...round.products.filter(p=>eligible(masters.get(p.id)||p)),...state.products.filter(p=>!round.products.some(r=>r.id===p.id)&&eligible(p))]);
 for(const p of candidates){
  const master=masters.get(p.id)||p;
  if(specialOnlyIds.includes(p.id)||master.specialPackagingOnly)continue;
  const cat=categories.find(c=>c.ids?.includes(p.id))||categories.find(c=>c.id===normalId(p));
  const templates=(state.supplierTemplates||[]).filter(t=>t.kind===cat.id&&supplierTemplateAvailable(t,round.date.slice(0,7)));
  if(templates.length>1)throw Error('利用する注文票を一つに確定してください');
  const t=templates[0], exact=(t?.rows||[]).map((row,i)=>({row,i})).filter(({row})=>productKey(row.name)===productKey(clean(p))&&same(row,p));
  if(exact.length>1)throw Error('掲載位置の照合が必要です');
  const listing=exact[0];
  // Inactive/retired/test items never leak. An active old seasonal item can
  // appear as a wish, without changing its master lifecycle or round snapshot.
  const current=round.products.some(r=>r.id===p.id)&&productAvailable(master,round.date,round.id);
  const listed=!!listing&&current;
  products.push({id:p.id,category:cat.id,name:p.name,pack:pack(p),unitLabel:pack(p)?pack(p).size+pack(p).unit+'入り':'販売単位（商品名参照）',price:money(p)??null,listed,position:listed?listing.i:null,wish:!listed||!current||money(p)==null});
 }
 // Unmapped printed rows must be resolved; a silently incomplete list is unsafe.
 for(const cat of categories){
  const t=(state.supplierTemplates||[]).find(t=>t.kind===cat.id&&supplierTemplateAvailable(t,round.date.slice(0,7)));
  if(t&&t.rows.some((r,i)=>products.filter(p=>p.category===cat.id&&p.listed&&p.position===i).length!==1))throw Error('注文票の掲載商品に未照合・重複があります');
 }
 const cs=categories.filter(c=>products.some(p=>p.category===c.id)).map(c=>{
  const sent=(state.supplierDispatches||[]).some(x=>x.roundId===round.id&&['sent','accepted'].includes(x.status)&&(x.kind===c.id||!x.kind));
  const time=closeTimes[c.id]||'23:59:59.999';if(!/^\d\d:\d\d:\d\d(?:\.\d{3})?$/.test(time))throw Error('受付時刻を確認してください');
  const closesAt=c.date+'T'+time+'+09:00';if(!Number.isFinite(Date.parse(closesAt)))throw Error('締切を確認してください');
  const value={id:c.id,label:c.label,date:c.date,closesAt,sent,closed:false};
  return {...value,status:categoryState(value,now)};
 });
 return {id:catalogId,roundId:round.id,version,date:round.date,categories:cs,products:products.sort((a,b)=>(a.position??Infinity)-(b.position??Infinity))};
}
export function invitation(catalogs,{mode='募集',now=Date.now(),urlFor,extra=''}={}){
 return catalogs.map(c=>{
  const header=shortDate(c.date)+'着のわっぱん';
  if(mode==='予告')return header+'を予定しています。詳細は後日お知らせします。';
  const open=c.categories.filter(x=>categoryState(x,now)==='open');
  if(!open.length)return header+'：受付終了しました。';
  return [header+(mode==='募集'?'のご注文を受け付けます。':'の受付締切をご案内します。'),...open.map(x=>x.label+'　'+shortDate(x.date)+'まで'),urlFor(c),'商品と数量を選んで送信してください。定期注文は通常どおり継続します。今回だけ休みたい方は休止欄からお知らせください。'].join('\n');
 }).join('\n\n')+(extra?'\n\n'+extra:'');
}
