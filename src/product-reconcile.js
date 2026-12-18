import {normalize, snapshot, price} from './domain.js';

// A supplier may add an explicit weight/pack to an older, abbreviated name.
// This is only a proposal: the operator sees every pair before one batch save.
const stem = name => normalize(name)
  .replace(/約?\d+(?:\.\d+)?(?:g|ｇ|グラム)(?:×\d+個)?$/u, '')
  .replace(/約?\d+(?:\.\d+)?(?:g|ｇ|グラム)×\d+個$/u, '');

export function priceReconciliation(state, roundId, format) {
  const round=state.rounds.find(r=>r.id===roundId);
  if(!round || round.status!=='入力中' || round.invoice ||
    state.billingReviews?.some(x=>x.roundId===roundId) ||
    state.collectionEntries?.some(x=>x.roundId===roundId)) return [];
  const month=round.date.slice(0,7);
  const claimed=new Set();
  return (format?[format]:['bread','sweets']).flatMap(kind=>{
    const latest=[...(state.productImportHistory||[])]
      .filter(h=>h.month===month && h.format===kind)
      .sort((a,b)=>String(b.at).localeCompare(String(a.at)))[0];
    return (latest?.products||[]).flatMap(row=>{
    const current=state.products.filter(p=>p.active!==false && !p.retiredDuplicate &&
      p.category===row.category && normalize(p.sourceName||p.name)===normalize(row.name) && p.gross===row.gross);
    if(current.length!==1) return [];
    const next=current[0];
    const old=state.products.filter(p=>p.id!==next.id && !p.retiredDuplicate &&
      p.category===next.category && stem(p.name)===stem(row.name) &&
      normalize(p.name)!==normalize(row.name) &&
      // An explicit old pack may represent a different unit. Never infer one.
      !/\d+(?:個|本|袋|枚|パック)/u.test(normalize(p.name)) &&
      p.mode!=='manual');
    if(old.length!==1 || claimed.has(old[0].id)) return [];
    const previous=round.products.find(p=>p.id===old[0].id);
    const imported=round.products.find(p=>p.id===next.id);
    if(!previous || !imported || previous.price===price(next) ||
       Object.values(round.orders).some(o=>(o.quantities?.[next.id]||0)>0) ||
       state.rounds.some(r=>r.id!==roundId && Object.values(r.orders).some(o=>(o.quantities?.[next.id]||0)>0)) ||
       (state.stocks||[]).some(x=>x.productId===next.id) ||
       (state.events||[]).some(x=>x.lines?.some(l=>l.productId===next.id))) return [];
    claimed.add(old[0].id);
    return [{format:kind,oldId:old[0].id,newId:next.id,oldName:previous.name,newName:next.name,oldPrice:previous.price,newPrice:price(next)}];
    });
  });
}

export function applyPriceReconciliation(state,roundId,expected) {
  const current=priceReconciliation(state,roundId);
  if(!expected.length || current.length!==expected.length ||
    current.some((x,i)=>x.format!==expected[i].format || x.oldId!==expected[i].oldId || x.newId!==expected[i].newId || x.oldPrice!==expected[i].oldPrice || x.newPrice!==expected[i].newPrice))
    throw Error('商品や注文の状態が変わりました。最新の内容を確認し直してください');
  const round=state.rounds.find(r=>r.id===roundId);
  for(const pair of current){
    const old=state.products.find(p=>p.id===pair.oldId), next=state.products.find(p=>p.id===pair.newId);
    Object.assign(old,{gross:next.gross,sourceName:next.sourceName,name:next.name,
      section:next.section,category:next.category,faxOrder:next.faxOrder,
      priceSource:'sheet'});
    const at=round.products.findIndex(p=>p.id===old.id);
    round.products[at]=snapshot(old,{snackOnly:true});
    round.products=round.products.filter(p=>p.id!==next.id);
    next.retiredDuplicate=true;
  }
  for(const format of new Set(current.map(pair=>pair.format))){
    const importRecord=[...(state.productImportHistory||[])]
      .filter(h=>h.month===round.date.slice(0,7) && h.format===format)
      .sort((a,b)=>String(b.at).localeCompare(String(a.at)))[0];
    importRecord.reconciliations=[...(importRecord.reconciliations||[]),{
      at:new Date().toISOString(),roundId,
      pairs:current.filter(pair=>pair.format===format).map(({oldId,newId,oldPrice,newPrice})=>({oldId,newId,oldPrice,newPrice})),
    }];
  }
  return current.length;
}
