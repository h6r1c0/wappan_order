import {deliveryTotals,salesCutQuantities} from './commerce.js';
import {procurementGroup} from './procurement-groups.js';
import {productImportIdentity} from './product-names.js';

const datePattern=/^\d{4}-\d{2}-\d{2}$/;
export const validDate=value=>datePattern.test(value||'')&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`))&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
export function offsetDate(date,days){
  if(!validDate(date))throw Error('納品日を確認してください');
  const d=new Date(`${date}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}
export const shortDate=date=>`${Number(date.slice(5,7))}/${Number(date.slice(8))}（${'日月火水木金土'[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
export const defaultDeadlines=(date,settings=defaultSettings)=>({sweets:offsetDate(date,-settings.sweetsDays),bread:offsetDate(date,-settings.breadDays),supplierSweets:offsetDate(date,-(settings.supplierSweetsDays??14)),supplierBread:offsetDate(date,-(settings.supplierBreadDays??7)),exceptions:[]});
export const deadlines=(round,settings=defaultSettings)=>{
  const saved=round.orderDeadlines||{};
  const normal=defaultDeadlines(round.date,settings);
  // The earlier draft had one optional supplier deadline. Preserve a date that was
  // explicitly entered, while an empty draft inherits the newly confirmed defaults.
  const legacy=saved.supplier&&validDate(saved.supplier)?saved.supplier:null;
  return {...normal,...saved,
    supplierSweets:saved.supplierSweets||legacy||normal.supplierSweets,
    supplierBread:saved.supplierBread||legacy||normal.supplierBread,
    exceptions:saved.exceptions||[]};
};
export const defaultSettings={contact:'花房母',customer:'おひさま保育園 父母の会',addressee:'わっぱん ご担当者様',greeting:'いつもありがとうございます。下記のとおりお願いいたします。',notice:'税込価格の1円台を切り捨てた額で販売します。\n欲しい方は品名と数量を{連絡先}までご連絡ください。',sweetsDays:16,breadDays:9,supplierSweetsDays:14,supplierBreadDays:7};
export const supplierSettings=state=>({...defaultSettings,...state.supplierOrderSettings});
export function guideText(rounds,settings=supplierSettings({})){
  if(!rounds.length)throw Error('納品日を選んでください');
  const ordered=[...rounds].sort((a,b)=>a.date.localeCompare(b.date));
  const header=ordered.length===1?`${Number(ordered[0].date.slice(5,7))}月のわっぱん\n${shortDate(ordered[0].date)}到着`:`${[...new Set(ordered.map(r=>Number(r.date.slice(5,7))))].join('・')}月のわっぱん（${ordered.map(r=>shortDate(r.date)).join('、')}到着）`;
  const blocks=ordered.map(round=>{
    const d=deadlines(round,settings);
    const entries=[['焼き菓子',d.sweets],...d.exceptions.map(x=>[x.label,x.date]),[d.breadLabel|| (d.exceptions.length?'パン（別締切の商品を除く）':'パン'),d.bread]];
    return `${ordered.length>1?`\n${shortDate(round.date)}到着分\n`:''}注文〆切日\n${entries.map(([label,date])=>`${label}　${shortDate(date)}`).join('\n')}`;
  });
  return `${header}\n\n${blocks.join('\n\n')}\n\n${settings.notice.replaceAll('{連絡先}',settings.contact).trim()}`;
}

export const productKey=name=>productImportIdentity(name||'').normalize('NFKC').replace(/[\s　・･]/g,'').toLowerCase();
export const productFamily=name=>productKey(name).replace(/【スライス】/g,'').replace(/\d+(?:個|本|袋|枚|パック|斤|種)(?:入り)?/g,'').replace(/約\d+(?:g|㎝|cm)[×x]?/g,'').replace(/\(冷\)/g,'').replace(/[×x]$/g,'');
export const packSpec=name=>{const m=[...String(name||'').normalize('NFKC').replace(/\s/g,'').matchAll(/(\d+)(個|本|袋|枚|パック|斤|種)(?:入り)?/g)].at(-1);return m?{size:Number(m[1]),unit:m[2]}:null;};
export const packSize=name=>packSpec(name)?.size??null;
const samePackage=(a,b)=>JSON.stringify(packSpec(a))===JSON.stringify(packSpec(b));
export function neededLines(state,round){
  const sent=new Map(),sentCut=new Map(),unknownCut=new Set();
  for(const doc of state.supplierDispatches||[]){if(doc.roundId!==round.id||doc.status!=='sent')continue;
    for(const line of doc.lines)if(line.qty>0||doc.acceptedAt){
      sent.set(line.productId,(sent.get(line.productId)||0)+line.qty);
      if(Number.isSafeInteger(line.slicedQty))sentCut.set(line.productId,(sentCut.get(line.productId)||0)+line.slicedQty);
      else unknownCut.add(line.productId);
    }
  }
  const cuts=new Map();
  const addCut=(id,q)=>{const key=procurementGroup(round,id)?.primaryId||id;cuts.set(key,(cuts.get(key)||0)+q);};
  for(const order of Object.values(round.orders||{}))for(const [id,q] of Object.entries(order.cutQuantities||{}))addCut(id,q);
  for(const [id,q] of Object.entries(salesCutQuantities(state,round.id)))addCut(id,q);
  const current=deliveryTotals(state,round);
  const joined=current.concat([...sent].filter(([id])=>!current.some(p=>p.id===id)).map(([id])=>({id,name:round.products.find(p=>p.id===id)?.name||'過去の発注商品',qty:0})));
  return joined.map(line=>{
    const product=round.products.find(p=>p.id===line.id);
    const master=state.products?.find(p=>p.id===line.id);
    // Same-ID source spelling restores the documented pack hidden by the UI
    // display name. Do not use another product ID or incompatible name.
    const original=master&&product&&productKey(master.name)===productKey(product.name)?master.sourceName:null;
    const ordered=sent.get(line.id)||0,orderedCut=sentCut.get(line.id)||0;
    return {...line,sourceName:product?.sourceName||original||product?.name||line.name,
      qty:line.qty-ordered,ordered,slicedQty:(cuts.get(line.id)||0)-orderedCut,orderedCut,
      unknownCut:unknownCut.has(line.id)&&((cuts.get(line.id)||0)>0||orderedCut>0||product?.cutSupported||product?.name.includes('食パン'))};
  }).filter(line=>line.qty!==0||line.slicedQty!==0||line.unknownCut);
}
export function supplierLineKind(state,round,line) {
  // Sheet membership, when unambiguous, overrides the broad bookkeeping category.
  // Never use a stale month's sheet or a merely similar name.
  const family=productFamily(line.sourceName||line.name);
  const matches=new Set((state.supplierTemplates||[]).filter(t=>supplierTemplateAvailable(t,round.date.slice(0,7))&&t.rows.some(row=>productFamily(row.name)===family)).map(t=>t.kind));
  return matches.size===1?[...matches][0]:(round.products.find(p=>p.id===line.id)?.category==='焼き菓子'?'sweets':'bread');
}
// Pending reductions are not supplier acceptance. A new increase may also
// be incorrect if the original reduction is later accepted. Match confirmed
// procurement aliases, not similar names; do not block unrelated products.
export function pendingDispatchReduction(state,round,productId){
  const key=id=>procurementGroup(round,id)?.primaryId||id;
  return (state.supplierDispatches||[]).filter(d=>d.roundId===round.id&&d.status==='sent'&&!d.acceptedAt&&d.lines?.some(l=>l.qty<0&&key(l.productId)===key(productId))).map(d=>d.id);
}

export function planDispatch(state,round,template,selectedIds=null,mappingOverrides={}){
  if(!template||!Array.isArray(template.rows)||!template.pdf)throw Error('この納品日に使う注文書PDFを選んでください');
  if(/季節菓子/.test(template.name||''))throw Error('季節菓子の別用紙は記入位置を未確認です。自動発注書には使えません');
  if(template.month&&template.month!==round.date.slice(0,7)&&template.kind==='bread')throw Error('注文書の対象月と納品月が一致しません');
  if(!supplierTemplateAvailable(template,round.date.slice(0,7)))throw Error('注文書の対象期間と納品月が一致しません');
  const all=neededLines(state,round);
  const matchesKind=line=>supplierLineKind(state,round,line)===template.kind;
  const lines=all.filter(x=>matchesKind(x)&&(!selectedIds||selectedIds.includes(x.id)));
  const issues=[],placements=[],notes=[];
  if(selectedIds?.some(id=>all.some(x=>x.id===id&&!matchesKind(x))))issues.push('選択した商品と注文書の種類が一致しません');
  if(template.kind==='sweets'&&all.some(x=>x.qty>0&&supplierLineKind(state,round,x)==='bread'))notes.push(`パンは後日あらためて注文します。${round.date.replaceAll('-','/')}納品分としてお願いいたします。`);
  for(const line of lines){
    const source=line.sourceName||line.name;
    const same=template.rows.filter(row=>productFamily(row.name)===productFamily(source));
    const exact=same.filter(row=>samePackage(row.name,source));
    const override=mappingOverrides[line.id];
    if(override&&override!=='notes'&&!template.rows.some(x=>x.id===override)){issues.push(`${line.name}：選択した注文欄が見つかりません`);continue;}
    if(!override&&same.length>1&&exact.length!==1){issues.push(`${line.name}：注文欄が複数あり対応先を確定できません`);continue;}
    const row=override==='notes'?null:override?template.rows.find(x=>x.id===override):exact.length===1?exact[0]:same.length===1?same[0]:null;
    if(!row&&!override&&template.rows.some(x=>{const family=productFamily(x.name),wanted=productFamily(source);return wanted.length>=4&&family.length>=4&&(family.includes(wanted)||wanted.includes(family));})){
      issues.push(`${line.name}：似た商品欄があります。記入先を確認してください`);continue;
    }
    const actual=packSpec(source)||packSpec(template.units?.[line.id]),listed=row?packSpec(row.name):null;
    const packageAgrees=JSON.stringify(actual)===JSON.stringify(listed);
    if(line.unknownCut){issues.push(`${line.name}：過去の送付記録のスライス内訳が未確認です。再発注せず確認してください`);continue;}
    const slice=line.slicedQty||0,normal=line.qty-slice;
    if(slice*normal<0){issues.push(`${line.name}：通常とスライスの増減が逆方向です。先方への変更連絡を確認してください`);continue;}
    if(pendingDispatchReduction(state,round,line.id).length){issues.push(`${line.name}：減数の連絡を送付済みです。先方の回答を記録してください`);continue;}
    if(line.qty<0){
      notes.push(`${line.name}：送付済み${line.ordered}注文単位から${-line.qty}注文単位の減数・取消をご相談します。${slice?`（うちスライス ${-slice}注文単位）`:''}`);continue;
    }
    if(line.ordered>0)notes.push(`先日注文しました${line.name}${line.ordered}注文単位に加え、${line.qty}注文単位を追加でお願いいたします。合計${line.ordered+line.qty}注文単位です。`);
    const sliced=slice>0||/【スライス】/.test(line.name);
    if(sliced&&(!row||row.kind!=='bread-left'||row.y>=160||!packageAgrees)){issues.push(`${line.name}：スライス用の注文欄を確定できません`);continue;}
    if(row&&packageAgrees){
      const slicedQty=slice||(/【スライス】/.test(line.name)?line.qty:0);
      if(line.qty-slicedQty>0)placements.push({productId:line.id,rowId:row.id,qty:line.qty-slicedQty,sliced:false});
      if(slicedQty>0)placements.push({productId:line.id,rowId:row.id,qty:slicedQty,sliced:true});
      continue;
    }
    if(row&&actual?.size===1&&actual.unit==='個'&&listed?.unit==='個'&&listed.size>1&&line.ordered===0&&!lines.some(other=>other.id!==line.id&&productFamily(other.sourceName||other.name)===productFamily(source)&&samePackage(other.sourceName||other.name,row.name))){
      placements.push({productId:line.id,rowId:row.id,qty:line.qty,packCorrection:'1個入り'});
      notes.push(`${line.name}は1個入りでお願いいたします。`);continue;
    }
    const unit=actual!=null?`${actual.size}${actual.unit}入り`:(template.units?.[line.id]||'');
    if(!unit){issues.push(`${line.name}：注文単位が不明です。商品欄の対応か注文単位を確認してください`);continue;}
    notes.push(`${line.name}（${unit}）を${line.qty}注文単位${row?'追加で':''}お願いいたします。`);
  }
  const seen=new Set();for(const p of placements){const key=`${p.rowId}:${p.sliced?'slice':'normal'}`;if(seen.has(key))issues.push('同じ注文欄に異なる商品が重なっています');seen.add(key);}
  if(!lines.length)issues.push('今回発注する商品がありません');
  return {kind:template.kind,lines,placements,notes,issues};
}

// These are operational cautions, not guessed supplier acceptance rules.
// A sent PDF remains a record of sending even when acceptance is unknown.
export function dispatchCautions(round,settings,plan,asOf){
  if(!plan?.lines.length)return [];
  const result=[];
  const due=deadlines(round,settings);
  if(due.exceptions.length)result.push('別締切の商品を含む場合、仕入先の受付期限は自動判定できません。該当商品の条件を確認してください。');
  for(const [label,kind,key] of [['焼き菓子','焼き菓子','supplierSweets'],['パン','パン','supplierBread']]){
    if(due[key]>=asOf)continue;
    if(plan.kind?((plan.kind==='sweets')===(kind==='焼き菓子')):plan.lines.some(line=>(round.products.find(p=>p.id===line.id)?.category==='焼き菓子')===(kind==='焼き菓子')))
      result.push(`${label}の通常の仕入先期限（${shortDate(due[key])}）を過ぎています。送付前に受付可否を確認してください。`);
  }
  if(plan.lines.some(line=>line.ordered>0||line.qty<0))
    result.push('追加・減数・取消の受付条件は未確認です。仕入先へ可否を確認してください。送付の記録だけで受理や減数了承は確定しません。');
  return result;
}

export function recordDispatch(state,entry){
  if(state.supplierDispatches?.some(x=>x.id===entry.id))throw Error('この発注書は送付済みです');
  const round=state.rounds.find(r=>r.id===entry.roundId);
  if(!round)throw Error('注文回が見つかりません');
  if(!entry.pdf||!entry.lines?.length||entry.issues?.length)throw Error('未確認の発注書は送付済みにできません');
  if(entry.lines.some(x=>!Number.isSafeInteger(x.qty)||!x.productId))throw Error('発注数量を確認してください');
  if(entry.lines.some(x=>pendingDispatchReduction(state,round,x.productId).length))throw Error('減数の連絡を送付済みです。先方の回答を記録してください');
  // A second device may have saved a different dispatch after this PDF was made.
  // Keep the exact sent snapshot, but never add it twice against a newer baseline.
  const ordered=new Map();
  for(const doc of state.supplierDispatches||[])if(doc.roundId===entry.roundId&&doc.status==='sent')
    for(const line of doc.lines)if(line.qty>0||doc.acceptedAt)
      ordered.set(line.productId,(ordered.get(line.productId)||0)+line.qty);
  const cutOrdered=new Map();
  for(const doc of state.supplierDispatches||[])if(doc.roundId===entry.roundId&&doc.status==='sent')
    for(const line of doc.lines)if((line.qty>0||doc.acceptedAt)&&Number.isSafeInteger(line.slicedQty))
      cutOrdered.set(line.productId,(cutOrdered.get(line.productId)||0)+line.slicedQty);
  if(entry.lines.some(x=>x.orderedBefore!=null&&x.orderedBefore!==(ordered.get(x.productId)||0)||x.orderedCutBefore!=null&&x.orderedCutBefore!==(cutOrdered.get(x.productId)||0)))
    throw Error('別の発注書が先に送付済みです。最新の発注済み数量と、この用紙を照合してください');
  state.supplierDispatches??=[];
  state.supplierDispatches.push({...structuredClone(entry),status:'sent'});
}
export function acceptDispatchCorrection(state,id){
  const item=(state.supplierDispatches||[]).find(x=>x.id===id);
  if(!item||!item.lines.some(x=>x.qty<0)||item.acceptedAt)throw Error('減数連絡の記録を確認してください');
  item.acceptedAt=new Date().toISOString();
  item.acceptanceHistory=[...(item.acceptanceHistory||[]),{at:item.acceptedAt,description:'先方の減数了承を記録'}];
}
export function rememberProductSourceTemplate(state,template,importedMonth){
  if(!template || !/^20\d\d-\d\d$/.test(template.month||importedMonth))throw Error('発注書用紙の対象月を確認してください');
  state.supplierTemplates??=[];
  const existing=state.supplierTemplates.find(x=>x.pdf===template.pdf&&(x.validFrom||x.month===(template.month||importedMonth)));
  if(existing)return existing;
  const saved={...template,month:template.month||importedMonth,origin:'product-import'};
  state.supplierTemplates.push(saved);
  return saved;
}
export function supplierTemplateAvailable(template,month){
  if(/季節菓子/.test(template.name||''))return false;
  if(template.validFrom&&template.validTo)return template.validFrom<=month&&month<=template.validTo;
  return !template.month||template.month===month;
}

// Free text is separate from generated instructions; a historical send is immutable.
// No preset or previous text is automatically copied into a new delivery.
export function composeSupplierMessage(greeting,autoNotes,notice){
  const seen=new Set();
  return [greeting,...autoNotes,notice].flatMap(x=>String(x||'').split('\n')).map(x=>x.trim()).filter(x=>x&&!seen.has(x)&&(seen.add(x),true)).join('\n');
}
export function saveSupplierPreset(state,{id,label,text}){
  label=String(label||'').trim();text=String(text||'').trim();
  if(!id||!label||!text||text.length>4000||label.length>80)throw Error('定型文の名前と文章を確認してください');
  state.supplierMessagePresets??=[];
  const existing=state.supplierMessagePresets.find(x=>x.id===id);
  if(existing)Object.assign(existing,{label,text});else state.supplierMessagePresets.push({id,label,text});
}
export function removeSupplierPreset(state,id){
  state.supplierMessagePresets=(state.supplierMessagePresets||[]).filter(x=>x.id!==id);
}
export function supplierNoticeHistory(state,query=''){
  const q=String(query).normalize('NFKC').trim();
  return (state.supplierDispatches||[]).filter(x=>x.status==='sent'&&x.notice?.trim()).map(x=>({
    id:x.id, date:x.deliveryDate||state.rounds.find(r=>r.id===x.roundId)?.date||'日付不明',
    templateName:x.templateName, kind:x.kind||'', sentAt:x.sentAt, text:x.notice
  })).filter(x=>!q||[x.date,x.templateName,x.text].join(' ').normalize('NFKC').includes(q))
    .sort((a,b)=>String(b.sentAt).localeCompare(String(a.sentAt)));
}
