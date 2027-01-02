import {neededLines,packSpec,validDate,pendingDispatchReduction} from './supplier-order.js';
import {procurementGroup} from './procurement-groups.js';

// Seasonal source applicability is separate from the normal-sheet selector,
// which intentionally blocks unmeasured seasonal layouts. A confirmed
// seasonal date cannot silently override a contradictory printed period.
function ticketPeriodMatches(source,date){
 const month=date.slice(0,7),validMonth=m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m||'');
 if(source.deliveryDate&&source.deliveryDate!==date)return false;
 if(source.validFrom||source.validTo)return validMonth(source.validFrom)&&validMonth(source.validTo)&&source.validFrom<=month&&month<=source.validTo;
 return !source.month||(validMonth(source.month)&&source.month===month);
}

// The version identifies the actual source PDF, not the mutable saved row
// mappings or its display label. This does not certify the form's layout.
export async function supplierTicketVersion(template){
  if(!template?.pdf)throw Error('別注文票の原本を確認してください');
  let bytes;
  try{bytes=Uint8Array.from(atob(template.pdf),c=>c.charCodeAt(0));}
  catch{throw Error('別注文票の原本を読み取れません');}
  if(bytes.length<5||new TextDecoder().decode(bytes.slice(0,5))!=='%PDF-')
    throw Error('別注文票のPDF原本を確認してください');
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
}

// Read-only partition. An explicit, evidence-backed relationship is needed;
// names, broad product categories and seasonal labels cannot assign a ticket.
// The normal and special lists are disjoint, and all sent/delta quantities
// come from the existing global dispatch calculation. No PDF/render/send
// permission is implied by a valid scope. The special layout is still gated.
export async function partitionSupplierTickets(state,round,tickets=[]){
  if(!round||!validDate(round.date)||!Array.isArray(tickets))throw Error('対象納品日と注文票を確認してください');
  const templateIds=new Set(),versions=new Set(),ticketIds=new Set(),assignments=new Map(),normalized=[];
  for(const t of tickets){
    if(!String(t.id||'').trim()||ticketIds.has(t.id)||!String(t.templateId||'').trim()||
      templateIds.has(t.templateId)||!String(t.evidence||'').trim()||
      t.deliveryDate!==round.date||!validDate(t.supplierDeadline)||t.supplierDeadline>round.date||
      !Array.isArray(t.products)||!t.products.length)
      throw Error('別注文票・納品日・個別発注期限・確認根拠を確認してください');
    const found=(state.supplierTemplates||[]).filter(x=>x.id===t.templateId);
    if(found.length!==1||!ticketPeriodMatches(found[0],round.date)||await supplierTicketVersion(found[0])!==t.templateVersion)
      throw Error('別注文票原本の版が一致しません');
    if(versions.has(t.templateVersion))throw Error('同じ注文票原本が重複指定されています');
    ticketIds.add(t.id);templateIds.add(t.templateId);versions.add(t.templateVersion);
    const productIds=[];
    for(const p of t.products){
      const original=round.products.find(x=>x.id===p.productId);
      if(!original)throw Error('対象回に存在する商品を指定してください');
      const id=procurementGroup(round,original.id)?.primaryId||original.id;
      const product=round.products.find(x=>x.id===id);
      const expected=packSpec(product?.sourceName||product?.name);
      if(!expected||expected.unit!==p.unit?.unit||expected.size!==p.unit?.size)
        throw Error('別注文票の商品販売単位を確認してください');
      if(assignments.has(id))throw Error('同一商品が複数の注文票に割り当てられています');
      assignments.set(id,t.id);productIds.push(id);
    }
    normalized.push({id:t.id,templateId:t.templateId,templateVersion:t.templateVersion,
      deliveryDate:t.deliveryDate,supplierDeadline:t.supplierDeadline,productIds});
  }
  const all=neededLines(state,round);
  const normal=[],buckets=new Map(normalized.map(t=>[t.id,[]]));
  for(const l of all){
    const id=procurementGroup(round,l.id)?.primaryId||l.id;
    const assigned=assignments.get(id);
    if(assigned)buckets.get(assigned).push(l);else normal.push(l);
  }
  return {normal,tickets:normalized.map(t=>({...t,lines:buckets.get(t.id),
    pendingReductions:t.productIds.flatMap(productId=>pendingDispatchReduction(state,round,productId).map(dispatchId=>({productId,dispatchId}))) }))};
}
