import {procurementMembers,roundProductChoices} from './procurement-groups.js';
import {productCandidates,looksLikePersonalName,samePack,exactProductCandidates,aliasKey} from './line-import.js';
import {salesOrderQuantities,setSalesOrderQuantities,snackOrderQuantities,setSnackOrderQuantities} from './commerce.js';
import {uid,snapshot} from './domain.js';
import {productDisplayName,productImportIdentity} from './product-names.js';

const clean=x=>String(x||'').normalize('NFKC').trim();
export const batchRowSignature=x=>JSON.stringify([x.raw,x.kind,x.buyerId||'',x.productId,x.qty]);
export function existingBatchOrder(state,round,row){
  if(!row.productId)return false;
  const members=procurementMembers(round,row.productId);
  if(row.kind==='personal')return !!(row.buyerId&&members.some(id=>round.orders[row.buyerId]?.quantities?.[id]>0));
  if(row.kind==='sales')return members.some(id=>salesOrderQuantities(state,round.id)[id]>0);
  if(row.kind==='snack')return members.some(id=>snackOrderQuantities(state,round.id)[id]>0);
  return false;
}
// A reported sale from the 2026-10-16 round, offered only as an editable
// reference. It is never written to master data or other rounds implicitly.
export function specialSaleReference(round,name){
  const key=productImportIdentity(name).normalize('NFKC').replace(/[\s　・･]/g,'');
  return round.date==='2026-10-16'&&key==='天然酵母ハイジの白パン1個'?120:null;
}
const section=line=>{
  const heading=line.replace(/^[【\[]|[】\]]$/g,'').trim();
  if(/^(?:個人注文|個人分)$/.test(heading))return 'personal';
  if(/^(?:販売|販売用|園内販売|園内販売用)(?:[・･／/]\s*.+)?$/.test(heading))return 'sales';
  if(/^(?:おやつ|おやつ用)(?:[・･／/]\s*.+)?$/.test(heading))return 'snack';
  return null;
};
// Independent source text is checked even after the selected product or editable label changes.
export function batchProductQuery(raw){
 const line=clean(raw).replace(/^.+?[:：]\s*/,'').replace(/^[・●]\s*/,'');
 const match=line.match(/^(.+?)\s*(?:[×x✕*]\s*)?(\d+)\s*(?:個|袋|本|点)?\s*$/);
 const productName=match?.[1]?.replace(/[×x✕*]\s*$/,'').trim()||line;
 return /\d+\s*個\s*$/.test(line)&&!/\d+\s*個/.test(productName)?line:productName;
}
export function batchProducts(state,round,{all=false}={}){
 const products=round.products.map(p=>{
   const master=state.products.find(x=>x.id===p.id);
   return {...p,sourceName:p.sourceName||master?.sourceName,verifiedImportNames:[...new Set([...(p.verifiedImportNames||[]),...(master?.verifiedImportNames||[])])]};
 });
 return all?products:roundProductChoices(round,products);
}
export function reclassifyBuyerHeading(rows,index,buyerId,buyerName){
 const header=rows[index],oldGroup=header?.groupId;
 if(!buyerId||!header||header.qty>0||header.productId)throw Error('商品ではない購入者の見出しを選んでください');
 return rows.map((x,i)=>{
   if(i===index)return {...x,ignored:true,held:false,headingOnly:true,buyerId,buyerName};
   if(i<index)return x;
   const boundary=rows.slice(index+1,i+1).some(y=>y.kind!=='personal'||y.qty===0||
      (oldGroup!=null&&y.groupId!==oldGroup)||(oldGroup==null&&(y.buyerId||y.buyerName)&&y.buyerName!==header.buyerName));
   if(boundary)return x;
   return {...x,kind:'personal',buyerId,buyerName,confirmedBuyerAlias:header.raw,held:!!x.manualHold||!x.productId||!x.qty};
 });
}
export function parseBatchOrder(text,state,round){
  let kind=null,buyerId='',buyerName='',groupId=-1;const rows=[],products=batchProducts(state,round);
  const eligible=state.buyers.filter(b=>!b.testOnly||round.test);
  const input=String(text).split(/\r?\n/);
  for(let lineIndex=0;lineIndex<input.length;lineIndex++){
    const rawLine=input[lineIndex];
    let line=clean(rawLine).replace(/^[・●]\s*/,'').replace(/[。！!]+$/,'');if(!line)continue;
    const next=section(line);if(next){kind=next;buyerId='';buyerName='';groupId=lineIndex;continue;}
    const inline=line.match(/^([^:：]+)[:：]\s*(.+)$/);
    if(inline&&(kind==='personal'||!kind)){
      const key=aliasKey(inline[1].replace(/(?:さん|様)$/,'').trim());const names=eligible.filter(b=>aliasKey(b.name)===key||state.aliases?.buyers?.[key]===b.id);groupId=lineIndex;
      if(names.length===1){kind='personal';buyerId=names[0].id;buyerName=names[0].name;line=inline[2].trim();}
      else {buyerId='';buyerName=inline[1].trim();kind='personal';line=inline[2].trim();}
    }
    const name=line.replace(/^(?:購入者|お名前|名前)\s*[:：]\s*/,'').replace(/(?:さん|様)$/,'').trim();
    const key=aliasKey(name),people=eligible.filter(b=>aliasKey(b.name)===key||state.aliases?.buyers?.[key]===b.id);
    if(people.length===1&&(!/\d/.test(name)||/^\w+$/.test(name))){kind='personal';buyerId=people[0].id;buyerName=people[0].name;groupId=lineIndex;continue;}
    const match=line.match(/^(.+?)\s*(?:[×x✕*]\s*)?(\d+)\s*(?:個|袋|本|点)?\s*$/);
    const productName=match?.[1]?.replace(/[×x✕*]\s*$/,'').trim()||line;
    const productQuery=/\d+\s*個\s*$/.test(line)&&!/\d+\s*個/.test(productName)?line:productName;
    const options=productCandidates(productQuery,products,state.aliases?.products);
    const exact=exactProductCandidates(productQuery,products,state.aliases?.products);
    const following=input.slice(lineIndex+1).find(x=>clean(x));
    if(!match&&!exact.length&&looksLikePersonalName(name)&&following&&/\d+\s*(?:個|袋|本|点)?\s*$/.test(clean(following))){
      kind='personal';buyerId='';buyerName=name;groupId=lineIndex;continue;
    }
    const qty=match?Number(match[2]):exact.length?1:0;
    rows.push({raw:clean(rawLine),productName,groupId,kind:kind||'',buyerId:kind==='personal'?buyerId:'',buyerName:kind==='personal'?buyerName:'',productId:exact.length===1?exact[0].id:'',qty,options,ignored:false});
  }
  return rows;
}
export function applyBatchOrder(state,roundId,rows){
  const round=state.rounds.find(r=>r.id===roundId);
  if(!round)throw Error('注文回が見つかりません');
  if(round.status!=='入力中')throw Error('確定済みの注文は各工程の訂正操作から変更してください');
  const signature=batchRowSignature;
  const included=rows.filter(x=>!x.ignored&&!x.held&&!(round.pasteRows||[]).includes(signature(x)));
  const held=rows.filter(x=>x.held&&!x.ignored);
  const excluded=rows.filter(x=>x.ignored);
  const pendingToRemove=excluded.filter(x=>x.pendingId&&round.pendingImports?.some(p=>p.id===x.pendingId));
  if(!included.length&&!held.length&&!pendingToRemove.length)throw Error(excluded.length?'除外済みです。保存する保留行はありません':'同じ注文内容は取込済みです');
  for(const row of held)if(!String(row.raw||'').trim()||!Number.isSafeInteger(row.qty)||row.qty<0||row.qty>100000000)
    throw Error(`「${row.raw}」の保留内容を確認してください`);
  const totals=new Map(),groupChoices=new Map();
  for(const row of included){
    if(!['personal','sales','snack'].includes(row.kind)||
      row.kind==='personal'&&!state.buyers.some(b=>b.id===row.buyerId)||
      !batchProducts(state,round,{all:true}).some(p=>p.id===row.productId&&samePack(row.productName||row.raw,p)&&samePack(batchProductQuery(row.raw),p))||
      !Number.isSafeInteger(row.qty)||row.qty<=0||row.qty>100000000)
      throw Error(`「${row.raw}」の区分・購入者・商品・数量を確認してください`);
    const key=`${row.kind}:${row.buyerId||''}:${row.productId}`;
    const members=procurementMembers(round,row.productId),groupKey=`${row.kind}:${row.buyerId||''}:${members.slice().sort().join(',')}`;
    if(groupChoices.has(groupKey)&&groupChoices.get(groupKey)!==row.productId)throw Error('同一商品が複数の旧・新商品として選択されています。注文を確認してください');
    groupChoices.set(groupKey,row.productId);
    if(members.length>1&&existingBatchOrder(state,round,row))throw Error('同一商品の注文は登録済みです。注文画面で確認してください');
    totals.set(key,(totals.get(key)||0)+row.qty);
  }
  const resolved=[...totals].sort((a,b)=>a[0].localeCompare(b[0]));
  const fingerprint=JSON.stringify(resolved);
  if(included.length&&(round.pasteImports||[]).includes(fingerprint))throw Error('同じ注文内容は取込済みです');
  const sales={...salesOrderQuantities(state,roundId)},snack={...snackOrderQuantities(state,roundId)};
  for(const [key,qty] of resolved){
    const [kind,buyerId,productId]=key.split(':');
    if(kind==='personal'){
      const b=state.buyers.find(b=>b.id===buyerId),old=round.orders[buyerId];
      if((old?.quantities?.[productId]||0)>0)throw Error(`${b.name}の${round.products.find(p=>p.id===productId).name}は登録済みです。注文画面で確認してください`);
      const fixed=Object.fromEntries((b.fixed||[]).filter(x=>round.products.some(p=>p.id===x.productId)).map(x=>[x.productId,x.qty]));
      round.orders[buyerId]={name:b.name,quantities:{...fixed,...(old?.quantities||{}),[productId]:qty},...(old?.cutQuantities?{cutQuantities:old.cutQuantities}:{})};
    }else if(kind==='sales'){
      if((sales[productId]||0)>0)throw Error('販売用の同じ商品は登録済みです。販売用の注文で確認してください');
      sales[productId]=qty;
    }else{
      if((snack[productId]||0)>0)throw Error('おやつ用の同じ商品は登録済みです。おやつ用の注文で確認してください');
      snack[productId]=qty;
    }
  }
  setSalesOrderQuantities(state,roundId,sales);
  setSnackOrderQuantities(state,roundId,snack);
  round.pasteImports??=[];if(included.length)round.pasteImports.push(fingerprint);
  round.pasteRows??=[];for(const row of included)round.pasteRows.push(signature(row));
  state.aliases??={products:{},buyers:{}};state.aliases.products??={};state.aliases.buyers??={};
  for(const row of included){
    const buyerKey=aliasKey(row.confirmedBuyerAlias||'');
    if(buyerKey&&row.kind==='personal'&&!state.buyers.some(b=>aliasKey(b.name)===buyerKey&&b.id!==row.buyerId)&&(!state.aliases.buyers[buyerKey]||state.aliases.buyers[buyerKey]===row.buyerId))state.aliases.buyers[buyerKey]=row.buyerId;
    const productKey=aliasKey(batchProductQuery(row.raw));
    if(row.confirmedProductAlias&&productKey){
      const existing=exactProductCandidates(batchProductQuery(row.raw),batchProducts(state,round),state.aliases.products);
      if((!existing.length||existing.every(p=>p.id===row.productId))&&(!state.aliases.products[productKey]||state.aliases.products[productKey]===row.productId)){
        state.aliases.products[productKey]=row.productId;
        const master=state.products.find(p=>p.id===row.productId&&p.active!==false&&!p.retiredDuplicate);
        const source=batchProductQuery(row.raw);
        if(master&&samePack(source,master)&&aliasKey(master.name)!==productKey)
          master.verifiedImportNames=[...new Set([...(master.verifiedImportNames||[]),source])];
      }
    }
  }
  round.pendingImports??=[];
  const processed=new Set(rows.filter(x=>x.pendingId).map(x=>x.pendingId));
  round.pendingImports=round.pendingImports.filter(x=>!processed.has(x.id));
  for(const row of held){
    const record={id:row.pendingId||uid(),raw:String(row.raw).slice(0,1000),productName:String(row.productName||row.raw).slice(0,300),productId:row.productId||'',qty:row.qty,kind:row.kind||'',buyerId:row.buyerId||'',buyerName:row.buyerName||'',holdReason:row.holdReason||'',manualHold:!!row.manualHold,groupId:row.groupId,confirmedBuyerAlias:row.confirmedBuyerAlias||'',confirmedProductAlias:!!row.confirmedProductAlias,at:new Date().toISOString()};
    if(!round.pendingImports.some(x=>x.raw===record.raw&&x.kind===record.kind&&x.buyerId===record.buyerId&&x.buyerName===record.buyerName&&x.qty===record.qty))round.pendingImports.push(record);
  }
  return included.length;
}
export function dismissPendingImport(state,roundId,pendingId){
  const round=state.rounds.find(r=>r.id===roundId);
  if(!round)throw Error('注文回が見つかりません');
  const pending=round.pendingImports||[];
  if(!pending.some(row=>row.id===pendingId))throw Error('保留行が見つかりません。最新の状態を確認してください');
  round.pendingImports=pending.filter(row=>row.id!==pendingId);
}
export function addSpecialProduct(state,roundId,rawName,sellingPrice,cost=null){
  const round=state.rounds.find(r=>r.id===roundId),name=productDisplayName(rawName);
  if(!round||round.status!=='入力中')throw Error('入力中の注文回を選んでください');
  if(!name||!/(?:\d+個)/.test(name))throw Error('商品名と1個・3個などの販売単位を確認してください');
  if(sellingPrice!=null&&(!Number.isSafeInteger(sellingPrice)||sellingPrice<0))throw Error('販売価格を確認してください');
  if(cost!=null&&(!Number.isSafeInteger(cost)||cost<0))throw Error('仕入単価を確認してください');
  const key=productImportIdentity(name).normalize('NFKC').replace(/[\s　・･]/g,'');
  const existing=state.products.find(p=>!p.retiredDuplicate&&productImportIdentity(p.name).normalize('NFKC').replace(/[\s　・･]/g,'')===key);
  if(existing){
    if(round.products.some(p=>p.id===existing.id))throw Error('同じ販売単位の商品はこの注文回に登録済みです');
    const item=snapshot(existing,{snackOnly:true});
    if(sellingPrice!=null){item.price=sellingPrice;item.priceSource='manual';}
    round.products.push(item);return existing.id;
  }
  const p={id:uid(),name,sourceName:String(rawName).trim(),gross:null,manual:sellingPrice,mode:sellingPrice==null?'auto':'manual',priceSource:sellingPrice==null?'unknown':'manual',cost,category:'パン',active:true,lifecycle:'once',roundId,importMonth:round.date.slice(0,7),start:'',end:''};
  state.products.push(p);round.products.push(snapshot(p,{snackOnly:true}));
  return p.id;
}
