import {addSale,assignUnknownSale,stockRemaining,validate,uid} from './domain.js';
import {aliasKey,exactProductCandidates,productCandidates,samePack} from './line-import.js';
import {equalValue,stableStringify} from './structural-equality.js';

const clean=x=>String(x??'').normalize('NFKC').trim();
const kana=x=>aliasKey(x).replace(/[ァ-ヶ]/gu,c=>String.fromCharCode(c.charCodeAt(0)-96));
const personKey=x=>kana(x).replace(/淺/g,'浅').replace(/邉|邊/g,'辺').replace(/(?:さん|様)$/u,'');
const integer=x=>Number.isSafeInteger(x)&&x>0&&x<=100000000;
const sum=xs=>xs.reduce((n,x)=>n+x,0);
const isUnknown=s=>s.pending||s.destinationType==='unknown';
const isPaid=s=>(s.destinationType||(!s.pending&&s.paid?'external':'buyer'))==='external'&&(s.paymentStatus|| (s.paid?'paid':'unconfirmed'))==='paid';
const saleDate=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const lockedBuyer=(s,r,b)=>!!r.collectionClose||r.status==='精算済み'||
  ['billingReviews','collectionEntries','collectionReconciliations','collectionCases','receivableItems'].some(k=>(s[k]||[]).some(x=>x.roundId===r.id&&x.buyerId===b))||
  (s.collectionAllocations||[]).some(x=>x.buyerId===b&&x.parts?.some(p=>p.itemId==='round:'+r.id+':'+b))||
  (s.collectionCredits||[]).some(x=>x.buyerId===b&&x.appliedTo==='round:'+r.id+':'+b)||
  (s.collectionEntries||[]).some(x=>x.buyerId===b&&x.itemId==='round:'+r.id+':'+b);
export const pasteStocks=(s,r)=>s.stocks.filter(st=>st.roundId===r.id&&!st.cancelled&&!st.marketId&&st.channel!=='external'&&st.test===r.test);
function stockProducts(s,r){
 return pasteStocks(s,r).map(st=>{
   const p=r.products.find(x=>x.id===st.productId),m=s.products.find(x=>x.id===st.productId);
   // The lot is the identity: even identical products in two lots are choices,
   // never silently combined if prices, cuts or provenance might differ.
   return {id:st.id,name:st.name,sourceName:p?.sourceName||m?.sourceName,
     verifiedImportNames:[...(p?.verifiedImportNames||[]),...(m?.verifiedImportNames||[])],productId:st.productId};
 });
}
export function pasteProductOptions(s,r,raw){
 const all=stockProducts(s,r),aliases={};
 const id=s.aliases?.products?.[aliasKey(raw)];
 if(id){const matches=all.filter(p=>p.productId===id);if(matches.length===1)aliases[aliasKey(raw)]=matches[0].id;}
 // 粒 is an explicit abbreviation for 粒あん only in a parenthetical
 // anpan designation; never conflate it with こしあん or another package.
 const query=clean(raw).replace(/^(あんぱん)\(粒\)/u,'$1(粒あん)');
 const exact=exactProductCandidates(query,all,aliases);
 return {exact,options:productCandidates(query,all,aliases)};
}
export function pasteBuyerOptions(s,raw){
 const key=personKey(raw);if(!key)return [];
 const direct=s.buyers.filter(b=>personKey(b.name)===key||s.aliases?.buyers?.[aliasKey(raw)]===b.id||personKey(b.kana)===key);
 if(direct.length)return direct;
 // Mixed surname + given-name kana: require the entire written surname
 // and an exact reading suffix; no automatic surname-only guess.
 const m=clean(raw).match(/^([㐀-鿿]+)([ぁ-んァ-ヶ]+)$/u);
 if(!m)return [];
 const surname=personKey(m[1]),given=personKey(m[2]);
 return s.buyers.filter(b=>personKey(b.name).startsWith(surname)&&personKey(b.kana).endsWith(given)&&personKey(b.kana).length>given.length);
}
const heading=line=>clean(line).replace(/^[【\[]|[】\]]$/g,'');
const parseQty=line=>{
 // Price annotations are unit-price evidence only, never an override.
 const price=line.match(/(?:単価\s*[:：]?\s*|[¥￥]\s*)([\d,]+)\s*円?/u)||line.match(/(?:^|\s)([\d,]+)円\s*$/u);
 const listed=price?Number(price[1].replaceAll(',','')):null;
 const without=price?line.slice(0,price.index)+line.slice(price.index+price[0].length):line;
 const paid=/(?:^|\s|[（(])(?:支払い済み|支払済み?|済)(?=$|\s|[）)])/u.test(without);
 const anonymous=without.trim().match(/^(?:済|支払い済み|支払済み?)\s+([\d]+)\s*(?:販売単位|個|袋|本|点)?$/u);
 if(anonymous)return {label:'済',qty:Number(anonymous[1]),listed,paid:true};
 const text=without.replace(/(?:^|\s|[（(])(?:支払い済み|支払済み?|済)(?=$|\s|[）)])[）)]?/gu,' ').trim();
 // Whitespace separates quantity from package size, or use × explicitly.
 const m=text.match(/^(.+?)(?:\s+[×x✕]?\s*|[×x✕])([\d]+)\s*(?:販売単位|個|袋|本|点)?$/u);
 return m?{label:m[1].trim(),qty:Number(m[2]),listed,paid}:null;
};
export function parseSalesPaste(text,s,r){
 const rows=[],supplements=[],issues=[];let mode='product',product='',buyer='',group=null,paidSection=false,pendingHeading='';const flush=()=>{if(pendingHeading)issues.push('商品・購入者見出しの後に数量がありません：'+pendingHeading);pendingHeading='';};
 const add=(line,productRaw,buyerRaw,qty,kind,listed)=>{const p=pasteProductOptions(s,r,productRaw),people=pasteBuyerOptions(s,buyerRaw);
   rows.push({raw:line,productRaw,buyerRaw,qty,kind,listed,stockId:p.exact.length===1?p.exact[0].id:'',buyerId:kind==='buyer'&&people.length===1?people[0].id:'',confirmInactive:false,ignored:false});};
 for(const raw of String(text).split(/\r?\n/u)){
  const line=clean(raw).replace(/^[・●]\s*/u,'');if(!line)continue;
  const h=heading(line);
  if(/^(?:[-―—]+)?(?:販売記録ここから|販売記録ここまで)(?:[-―—]+)?$/u.test(h))continue;
  const date=h.match(/^(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})日?\s*(?:着)?\s*(?:園内)?販売記録$/u);
  if(date){const d=(date[1]||r.date.slice(0,4))+'-'+date[2].padStart(2,'0')+'-'+date[3].padStart(2,'0');if(d!==r.date)issues.push('文章の納品日 '+d+' と対象回が一致しません');continue;}
  if(/^(?:購入者への振り分け|購入者への割当|商品別|商品ごと)$/u.test(h)){flush();mode='product';paidSection=false;product='';continue;}
  if(/^(?:購入者別|購入者ごと|購入者別の振り分け)$/u.test(h)){flush();mode='buyer';paidSection=false;buyer='';continue;}
  if(/^(?:支払い済み|支払済み?|済)$/u.test(h)){flush();mode='paid';paidSection=true;continue;}
  if(/^支払い済みの内訳補足(?:・重複登録禁止)?$/u.test(h)||/^支払済み内訳(?:・重複登録禁止)?$/u.test(h)){flush();mode='supp';group=null;continue;}
  if(mode==='supp'){
    const paidDate=h.match(/(?:ともに)?(\d{1,2})月(\d{1,2})日支払い済み。?$/u);if(paidDate){const d=r.date.slice(0,4)+'-'+paidDate[1].padStart(2,'0')+'-'+paidDate[2].padStart(2,'0');for(const supp of supplements)supp.date=d;continue;}
    if(/^(?:この内訳補足は、?上記の支払い済み数量に含まれています。?追加の販売・入金として登録しないでください。?|.+ともに\d{1,2}月\d{1,2}日支払い済み。?)$/u.test(h))continue;
    const total=h.match(/^合計\s*([\d,]+)\s*円$/u);
    if(total){if(!group||group.total!=null)issues.push('内訳補足の合計：'+line);else group.total=Number(total[1].replaceAll(',',''));continue;}
    const q=parseQty(line);
    if(q){if(!group){issues.push('内訳補足に購入者の見出しがありません：'+line);continue;}
      const p=pasteProductOptions(s,r,q.label);group.rows.push({raw:q.label,qty:q.qty,listed:q.listed,stockId:p.exact.length===1?p.exact[0].id:''});continue;}
    if(!/\d/u.test(h)){group={name:h,rows:[],total:null};supplements.push(group);}else issues.push('読み取れない内訳補足：'+line);
    continue;
  }
  // Explicit headings must be interpreted before quantity parsing: the
  // final number in a product name may be the package, not a sale quantity.
  if(!paidSection&&/^商品\s*[:：]/u.test(h)){flush();pendingHeading=h;mode='product';product=h.replace(/^商品\s*[:：]\s*/u,'');continue;}
  if(!paidSection&&/^購入者\s*[:：]/u.test(h)){flush();pendingHeading=h;mode='buyer';buyer=h.replace(/^購入者\s*[:：]\s*/u,'');continue;}
  const q=parseQty(line);
  if(q&&mode==='product'&&!paidSection&&!q.paid&&q.listed==null&&pasteProductOptions(s,r,h).exact.length&&!pasteBuyerOptions(s,q.label).length){flush();pendingHeading=h;product=h;continue;}
  if(!q){
    const p=pasteProductOptions(s,r,h),b=pasteBuyerOptions(s,h);
    if(mode==='paid'){issues.push('支払い済みの商品・数量を確認：'+line);continue;}
    if(p.exact.length&&!b.length){flush();pendingHeading=h;mode='product';product=h;continue;}
    if(b.length&&!p.exact.length){flush();pendingHeading=h;mode='buyer';buyer=h;continue;}
    if(mode==='product'&&!/\d/u.test(h)){flush();pendingHeading=h;product=h;continue;}
    if(mode==='buyer'&&!/\d/u.test(h)){flush();pendingHeading=h;buyer=h;continue;}
    issues.push('読み取れない行：'+line);continue;
  }
  if(paidSection){add(line,q.label,'',q.qty,'paid',q.listed);continue;}
  if(mode==='buyer'){if(!buyer){issues.push('購入者の見出しがありません：'+line);continue;}pendingHeading='';add(line,q.label,buyer,q.qty,q.paid?'paid':'buyer',q.listed);continue;}
  if(!product){issues.push('商品の見出しがありません：'+line);continue;}
  pendingHeading='';add(line,product,q.label,q.qty,q.paid||q.label==='済'?'paid':'buyer',q.listed);
 }
 flush();return {rows,supplements,issues,source:String(text).normalize('NFKC').split(/\r?\n/u).map(clean).filter(Boolean).join('\n')};
}
const keyFor=x=>JSON.stringify([x.stockId,x.kind,x.kind==='buyer'?x.buyerId:'']);
const saleKey=x=>JSON.stringify([x.stockId,isPaid(x)?'paid':x.destinationType==='buyer'||(!x.paid&&!x.pending&&x.buyerId)?'buyer':'other',isPaid(x)?'':x.buyerId||'']);
function grouped(rows){
 const m=new Map();for(const x of rows){const k=keyFor(x);if(!m.has(k))m.set(k,{stockId:x.stockId,kind:x.kind,buyerId:x.kind==='buyer'?x.buyerId:'',qty:0,rows:[]});const g=m.get(k);g.qty+=x.qty;g.rows.push(x);}
 return [...m.values()];
}
const canonical=groups=>stableStringify(groups.map(({stockId,kind,buyerId,qty})=>({stockId,kind,buyerId,qty})).sort((a,b)=>keyFor(a).localeCompare(keyFor(b))));
const cashFacts=(s,r,date)=>[
 ...(s.collectionEntries||[]).filter(x=>x.roundId===r.id||x.date===date),
 ...(s.externalCashReceipts||[]).filter(x=>x.roundId===r.id&&!((s.externalCashCorrections||[]).some(c=>c.targetId===x.id))),
 ...(s.otherSales||[]).filter(x=>!x.void&&x.date===date&&x.test===r.test),
 ...(s.bundleSales||[]).filter(x=>!x.void&&x.roundId===r.id&&x.date===date),
];
export function planSalesPaste(s,roundId,parsed,{date,confirmedStocks=[],confirmedCash=false}={}){
 const r=s.rounds.find(x=>x.id===roundId),issues=[...parsed.issues],rowIssues={},stockIssues={},groups=[];
 const result={issues,rowIssues,stockIssues,groups,stockSummaries:[],supplements:[],duplicate:false,cashReview:[],personal:0,paid:0,newPersonal:0,newPaid:0};
 if(!r){issues.push('対象回が見つかりません');return result;}
 if(!['納品済み','精算済み'].includes(r.status)||!r.shortageConfirmation||r.shortageConfirmation==='yes'&&!r.shortageReviewComplete)issues.push('納品・欠品確認を済ませてください');
 if(r.status==='精算済み'||r.collectionClose)issues.push('終了済みの回は元の販売・請求履歴から訂正してください');
 if(!saleDate(date)||date<r.date)issues.push('実際の販売日を確認してください');
 const stocks=pasteStocks(s,r),picked=parsed.rows.filter(x=>!x.ignored);
 if(!parsed.source||!picked.length)issues.push('保存する販売記録がありません');
 const valid=[];
 for(const row of picked){
   const bad=[],stock=stocks.find(x=>x.id===row.stockId),buyer=s.buyers.find(x=>x.id===row.buyerId);
   if(!stock)bad.push('対象回の販売用商品を選んでください');
   else {if(!samePack(row.productRaw,stockProducts(s,r).find(x=>x.id===stock.id)))bad.push('包装単位が一致しません');
     if(!Number.isSafeInteger(stock.price)||stock.price<0)bad.push('今回の販売単価を確認してください');
     if(row.listed!=null&&row.listed!==stock.price)bad.push('文章と今回の販売単価が一致しません');
     if(date<stock.date)bad.push('販売日が入荷日より前です');}
   if(!integer(row.qty))bad.push('数量を確認してください');
   if(row.kind==='buyer'){
     if(!buyer)bad.push('購入者を確認してください');
     else if((buyer.active===false||buyer.testOnly&&!r.test)&&!row.confirmInactive)bad.push('通常選択外の購入者です。この回での割当を確認してください');
   }else if(row.kind!=='paid')bad.push('処理区分を確認してください');
   if(bad.length)rowIssues[parsed.rows.indexOf(row)]=bad;else valid.push(row);
 }
 groups.push(...grouped(valid));const signature=canonical(groups);
 // A committed document is not reactivated after later corrections or voids.
 const prior=(s.salesPasteBatches||[]).find(b=>b.roundId===roundId&&(b.source===parsed.source&&b.date===date||!Object.keys(rowIssues).length&&b.signature===signature&&b.date===date));
 if(prior){result.duplicate=true;result.prior=prior;issues.push('同じ販売記録は保存済みです。訂正は販売履歴から行ってください');return result;}
 const paidCounts=new Map(groups.filter(g=>g.kind==='paid').map(g=>[g.stockId,g.qty]));
 const supplementCounts=new Map();
 for(const supp of parsed.supplements){
   const ss={name:supp.name,total:supp.total,calculated:0,issues:[]};
   if(supp.date&&supp.date!==date)ss.issues.push('内訳の支払日と販売日が一致しません');
   if(!supp.rows.length||!Number.isSafeInteger(supp.total)||supp.total<0)ss.issues.push('内訳・支払い合計を確認');
   for(const row of supp.rows){const stock=stocks.find(x=>x.id===row.stockId);
     if(!stock||!integer(row.qty)||row.listed!=null&&row.listed!==stock.price){ss.issues.push('内訳を照合できません：'+row.raw);continue;}
     ss.calculated+=stock.price*row.qty;supplementCounts.set(stock.id,(supplementCounts.get(stock.id)||0)+row.qty);}
   if(ss.calculated!==supp.total)ss.issues.push('支払い済み合計と今回の単価による計算が一致しません');
   result.supplements.push(ss);
 }
 for(const [id,q] of supplementCounts)if(q>(paidCounts.get(id)||0))issues.push('内訳補足が支払い済み数量を超えています：'+stocks.find(st=>st.id===id)?.name);
 if(result.supplements.some(x=>x.issues.length))issues.push('支払い済み内訳補足を確認してください（追加登録はしません）');
 for(const st of stocks){
  const lines=groups.filter(g=>g.stockId===st.id);if(!lines.length)continue;
  const existing=s.sales.filter(x=>x.stockId===st.id&&!x.void),known=existing.filter(x=>!isUnknown(x)),pending=existing.filter(isUnknown);
  const problems=[];
  if(s.sales.some(x=>x.stockId===st.id&&x.void))problems.push('取消済み販売があります。元の履歴から照合してください');
  if(existing.length&&!confirmedStocks.includes(st.id))problems.push('既存販売・未確認販売があります。同じ紙の記録か照合してください');
  // No old sale is overwritten. Subtract only matched, explicitly reviewed
  // quantities. Unmatched records require manual reconciliation first.
  for(const old of known){const g=lines.find(x=>keyFor(x)===saleKey(old));if(!g||old.date!==date||old.price!==st.price||g.kind==='buyer'&&old.chargeRoundId!==r.id)problems.push('既存販売の購入者・区分・単価・販売日が一致しません');}
  if(pending.some(x=>x.price!==st.price||x.date!==date))problems.push('未確認販売の単価・日付は元の記録から照合してください');
  let add=0;
  for(const g of lines){g.price=st.price;g.existing=sum(known.filter(x=>saleKey(x)===keyFor(g)&&x.date===date&&x.price===st.price).map(x=>x.qty));
    g.add=g.qty-g.existing;if(g.add<0)problems.push('既存販売数が文章の数量を超えています');
    if(g.add>0&&g.kind==='buyer'&&lockedBuyer(s,r,g.buyerId))problems.push('既に請求・集金記録がある購入者は元の記録から訂正してください');
    add+=Math.max(0,g.add);
    result[g.kind==='buyer'?'personal':'paid']+=g.qty*st.price;
    result[g.kind==='buyer'?'newPersonal':'newPaid']+=Math.max(0,g.add)*st.price;
  }
  const left=stockRemaining(s,st),unknownQty=sum(pending.map(x=>x.qty));
  if(add>left+unknownQty)problems.push('販売用在庫を超えています');
  if(unknownQty>add)problems.push('未確認販売の数量が文章を超えています');
  if(problems.length)stockIssues[st.id]=[...new Set(problems)];
  result.stockSummaries.push({stockId:st.id,name:st.name,left,existing:sum(known.map(x=>x.qty)),pending:unknownQty,after:left-Math.max(0,add-unknownQty),add,requested:sum(lines.map(g=>g.qty))});
 }
 if(groups.some(g=>g.kind==='paid'&&g.add>0)){result.cashReview=cashFacts(s,r,date);if(result.cashReview.length&&!confirmedCash)issues.push('同じ回・販売日の既存入金・販売記録と重複しないことを照合してください');}
 if(!groups.some(g=>g.add>0)&&!Object.keys(rowIssues).length&&!Object.keys(stockIssues).length)issues.push('新たに保存する販売はありません');
 result.signature=signature;return result;
}
export const SALES_PASTE_DESCRIPTION='園内販売記録の貼り付け';
export function applySalesPaste(state,roundId,parsed,options,requestId,expected){
 if(!requestId)throw Error('操作番号がありません');
 const prior=(state.salesPasteBatches||[]).find(x=>x.requestId===requestId);
 if(prior){if(prior.roundId!==roundId||prior.source!==parsed.source||prior.date!==options.date||prior.signature!==expected.signature)throw Error('操作番号の内容が変わっています');return prior;}
 const next=structuredClone(state),plan=planSalesPaste(next,roundId,parsed,options);
 if(plan.issues.length||Object.keys(plan.rowIssues).length||Object.keys(plan.stockIssues).length)throw Error('販売記録の照合が必要です。保存していません');
 if(!equalValue(plan,expected))throw Error('販売用在庫・既存記録が変わりました。もう一度照合してください');
 const refs=[];
 for(const g of plan.groups){
  if(!g.add)continue;
  const st=next.stocks.find(x=>x.id===g.stockId);
  const dest=g.kind==='buyer'?{destinationType:'buyer',buyerId:g.buyerId,chargeRoundId:roundId,paymentStatus:'later'}:{destinationType:'external',paymentStatus:'paid',destinationName:''};
  let left=g.add;
  for(const pending of next.sales.filter(x=>x.stockId===st.id&&!x.void&&isUnknown(x))){
    if(!left)break;const take=Math.min(left,pending.qty),sale=assignUnknownSale(next,pending.id,take,dest);refs.push(sale.id);left-=take;
  }
  if(left){addSale(next,st,{...dest,date:options.date,price:st.price,qty:left,note:'園内販売記録の貼り付け'});refs.push(next.sales.at(-1).id);}
 }
 const batch={requestId,roundId,date:options.date,source:parsed.source,signature:plan.signature,
   groups:plan.groups.map(({stockId,kind,buyerId,qty,existing,add,price})=>({stockId,kind,buyerId,qty,existing,add,price})),
   supplements:structuredClone(parsed.supplements),saleIds:refs,at:new Date().toISOString()};
 (next.salesPasteBatches??=[]).push(batch);validate(next);Object.assign(state,next);return batch;
}
