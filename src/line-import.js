import {matchedProduct} from './product-match.js';
const norm=s=>String(s).normalize('NFKC').replace(/(\d+)個入り/g,'$1個').replace(/[\s　・･]/g,'').toLowerCase();
const pack=s=>{
 const m=String(s).normalize('NFKC').match(/(\d+)\s*(個|本|袋)(?:入り)?|[（(](\d+)[）)]/);
 return m?{count:m[1]||m[3],unit:m[2]||''}:null;
};
const labels=p=>[p.name,p.sourceName,...(p.verifiedImportNames||[])].filter(Boolean);
const weight=s=>String(s).normalize('NFKC').match(/(?:約)?(\d+(?:\.\d+)?)\s*(g|kg|グラム|キログラム)(?![a-z])/i);
const weightGrams=m=>Number(m?.[1])*(["kg","キログラム"].includes(m?.[2]?.toLowerCase())?1000:1);
const packMatches=(a,b)=>a&&b&&a.count===b.count&&(!a.unit||!b.unit||a.unit===b.unit);
export function samePack(raw,p){
 const wanted=pack(raw),wantedWeight=weight(raw);if(!wanted&&!wantedWeight)return true;
 return labels(p||{}).some(x=>(!wanted||packMatches(wanted,pack(x)))&&(!wantedWeight||weightGrams(wantedWeight)===weightGrams(weight(x))));
}
// Normalize high-confidence differences only; never erase "ちび", "リーン", weight or variants.
const relaxedKey=s=>norm(s).replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96))
 .replace(/^天然酵母/u,'').replace(/の(?=[㐀-鿿])/gu,'')
 .replace(/\((?:涼|冷|常温|冷凍|りにゅーある)\)/gu,'')
 .replace(/\d+(?:個|本|袋)(?:入り)?$/u,'');
export function exactProductCandidates(raw,items,aliases={}){
 const direct=candidates(raw,items,aliases);
 if(direct.length)return direct;
 const wanted=pack(raw);if(!wanted||!wanted.unit)return [];
 const key=relaxedKey(raw);if(key.length<4)return [];
 const note=s=>norm(s).match(/\((?:涼|冷|常温|冷凍|リニューアル)\)/u)?.[0];
 const explicitNote=note(raw);
 return items.filter(p=>samePack(raw,p)&&labels(p).some(x=>relaxedKey(x)===key&&(!explicitNote||explicitNote===note(x))));
}
export const aliasKey=norm;
export function buyerCandidates(raw,people,aliases={}){
 const key=norm(raw),direct=people.filter(p=>norm(p.name)===key||p.id===aliases[key]);
 if(direct.length)return direct;
 const maybe=key.match(/^(.+)[(]([^()]+)[)]$/);
 if(!maybe)return [];
 const kana=s=>norm(s).replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96));
 // Surname is a suggestion only; equal-looking surnames are never auto-assigned.
 return people.filter(p=>norm(p.name).startsWith(maybe[1])).sort((a,b)=>Number(kana(b.kana||'').endsWith(kana(maybe[2])))-Number(kana(a.kana||'').endsWith(kana(maybe[2]))));
}
export function relatedProducts(raw,items){
 const name=norm(raw).replace(/\d+個/g,'').replace(/[\d×x✕*]+$/g,'');
 if(name.length<3)return [];
 return items.filter(p=>{
  const candidate=norm(p.name).replace(/\d+個/g,'');
  return candidate.includes(name)||name.includes(candidate)&&candidate.length>=3;
 }).sort((a,b)=>Number(samePack(raw,b))-Number(samePack(raw,a)));
}
const productKey=s=>norm(s).replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96))
 .replace(/湯種|湯だね|ゆだね/g,'ゆだね').replace(/りんご|林檎/g,'りん')
 .replace(/[（(]\d+[）)]|\d+個(?:入り)?/g,'').replace(/[^぀-ヿ㐀-鿿\w]/g,'');
function editDistance(a,b){
 let row=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));row=next;}
 return row[b.length];
}
export function productCandidates(raw,items,aliases={}){
 const exact=exactProductCandidates(raw,items,aliases);
 const key=productKey(raw);
 const ranked=items.filter(p=>samePack(raw,p)).map(p=>{
   const candidate=productKey(p.name),distance=Math.min(editDistance(key,candidate),editDistance(relaxedKey(raw),relaxedKey(p.name)));
   const shared=key.length>=3&&(candidate.includes(key)||key.includes(candidate));
   return {p,score:key===candidate||relaxedKey(raw)===relaxedKey(p.name)?0:shared?1:distance};
 }).filter(x=>key.length>=2&&x.score<=Math.max(2,Math.floor(key.length*.45)))
   .sort((a,b)=>a.score-b.score||a.p.name.localeCompare(b.p.name,'ja'));
 return [...new Map([...exact,...ranked.map(x=>x.p)].map(p=>[p.id,p])).values()].slice(0,5);
}
export function candidates(raw,items,aliases={}){
 const key=norm(raw), alias=aliases[key];
 const compatible=p=>samePack(raw,p);
 const savedAlias=alias&&items.find(p=>p.id===alias&&compatible(p));
 // A confirmed alias and a different exact master name are competing candidates,
 // not a reason to silently prefer either. Preserve explicit saved aliases above.
 const direct=items.filter(p=>compatible(p)&&(norm(p.name)===key||
   p.active!==false&&!p.retiredDuplicate&&[p.sourceName,...(p.verifiedImportNames||[])].some(label=>label&&norm(label)===key)));
 if(savedAlias)return [...new Map([savedAlias,...direct].map(p=>[p.id,p])).values()];
 if(direct.length)return direct;
 if(key.length<2)return [];
 const partial=items.filter(p=>compatible(p)&&norm(p.name).includes(key));
 const verified=matchedProduct(items,raw);
 if(verified&&compatible(verified)){
   // Display/import identity may omit "1個". Without an explicit pack or
   // direct spelling above, multiple pack candidates must remain unresolved.
   if(!pack(raw)&&partial.some(p=>p.id!==verified.id))return [...new Map([verified,...partial].map(p=>[p.id,p])).values()];
   return [verified];
 }
 return partial;
}
export function destinationCandidate(raw,s){
 const text=String(raw||'').trim(),people=candidates(text,s.buyers||[],s.aliases?.buyers);
 if(people.length===1)return {type:'buyer',buyerId:people[0].id,label:people[0].name,confidence:'exact'};
 if(people.length>1)return {type:'unknown',label:text,confidence:'ambiguous'};
 return {type:'external',label:text,confidence:'candidate'};
}
export function looksLikePersonalName(raw){
 const text=String(raw||'').trim().normalize('NFKC');
 return /^[^\d]{2,12}$/.test(text)&&!/(タイム|マルシェ|運動会|リズム|保育園|幼稚園|会社|団体|イベント|店舗|ショップ)/.test(text);
}
export function parseLineOrder(text,s,r){
 const products=[],buyers=[],unread=[];
 for(const original of text.split(/[\n、,]/).map(x=>x.trim()).filter(Boolean)){
  const line=original.normalize('NFKC').replace(/[。!！]+$/,'').trim();
  const match=line.match(/^(.+?)\s*(?:[×x✕*]\s*)?(\d+)\s*(?:個|袋|本|点)?\s*$/);
  if(match&&!/[\d.．]$/.test(match[1].trim())){
   const raw=match[1].replace(/[×x✕*]\s*$/,'').trim(),qty=Number(match[2]);
   const options=candidates(raw,r.products,s.aliases?.products);
   products.push({raw,qty,productId:options.length===1?options[0].id:'',options,include:true});
  }else{
   const productOptions=candidates(line,r.products,s.aliases?.products);
   if(productOptions.length){products.push({raw:line,qty:1,productId:productOptions.length===1?productOptions[0].id:'',options:productOptions,include:true});continue;}
   const options=candidates(line,s.buyers.filter(b=>!b.testOnly||r.test),s.aliases?.buyers);
   if(options.length)buyers.push({raw:line,options});else unread.push({raw:original,ignored:false,productOptions,destinationCandidate:destinationCandidate(line,s)});
  }
 }
 const nameCandidates=unread.filter(x=>looksLikePersonalName(x.raw));
 const suggestedBuyerName=!buyers.length&&products.length&&nameCandidates.length===1&&unread.length===1?String(nameCandidates[0].raw).replace(/[\s　]+/g,' ').trim():'';
 return {products,buyers,unread,buyerId:buyers.length===1&&buyers[0].options.length===1?buyers[0].options[0].id:'',suggestedBuyerName};
}
export function applyLineOrder(s,r,parsed,buyerId,mode='replace'){
 const b=s.buyers.find(b=>b.id===buyerId);if(!b)throw Error('購入者を選んでください');
 if(parsed.buyers.length>1)throw Error('購入者が複数含まれています。一人分ずつ貼り付けてください');
 if(parsed.unread.some(x=>!x.ignored))throw Error('読み取れなかった行を確認してください');
 const picked=parsed.products.filter(p=>p.include);if(!picked.length)throw Error('反映する商品がありません');
 const q={...(r.orders[b.id]?.quantities||Object.fromEntries(b.fixed.filter(f=>r.products.some(p=>p.id===f.productId)).map(f=>[f.productId,f.qty])))};
 const totals={};
 for(const p of picked){if(!r.products.some(x=>x.id===p.productId)||!Number.isSafeInteger(p.qty)||p.qty<0||p.qty>100000000)throw Error('商品と数量を確認してください');totals[p.productId]=(totals[p.productId]||0)+p.qty;}
 for(const [id,qty] of Object.entries(totals))q[id]=mode==='add'?(q[id]||0)+qty:qty;
 r.orders[b.id]={name:b.name,quantities:q};
 s.aliases??={products:{},buyers:{}};
 for(const p of picked)s.aliases.products[norm(p.raw)]=p.productId;
 if(parsed.buyers.length===1)s.aliases.buyers[norm(parsed.buyers[0].raw)]=b.id;
}
