import {price} from './domain.js';
import {orderReviewAllowed} from './order-review.js';
import {salesOrderQuantities,snackOrderQuantities} from './commerce.js';
import {confirmLinePrice} from './collection-workflow.js';
import {knownDistinctProducts} from './product-names.js';
import {samePack,aliasKey} from './line-import.js';
import {permanentProduct} from './excel.js';
// A confirmed identity is not a decision to stop future sales. Protect a
// continuing entry from being retired in favour of a one-round/month entry
// or a narrower availability window. Historical one-time entries may still
// be retired in favour of the current entry without altering their snapshots.
function assertContinuingAvailability(old,primary){
 const continuing=p=>permanentProduct(p.name)||p.lifecycle==='permanent'||p.lifecycle!=='once';
 // A once-only entry also has a scope. Different month/round IDs cannot
 // cover one another, even if the names and packaging are identical.
 const oldScope=old.importMonth?'month:'+old.importMonth:old.roundId?'round:'+old.roundId:null;
 const primaryScope=primary.importMonth?'month:'+primary.importMonth:primary.roundId?'round:'+primary.roundId:null;
 if((continuing(old)&&!continuing(primary))||
   (!continuing(old)&&!continuing(primary)&&(!oldScope||oldScope!==primaryScope))||
   (primary.start&&(!old.start||primary.start>old.start))||
   (primary.end&&(!old.end||primary.end<old.end)))
   throw Error('旧商品の取扱期間が狭まります。通常利用・期間限定の設定を先に確認してください');
}
// Only an explicitly confirmed master relationship. Historical IDs and every
// round's snapshot remain unchanged. A fixed order referencing the old ID must
// be reviewed separately; do not silently retire it.
export function retireConfirmedMasterDuplicate(state,{primaryId,oldId,evidence}){
 const primary=state.products.find(p=>p.id===primaryId),old=state.products.find(p=>p.id===oldId);
 if(!primary||!old||oldId===primaryId||primary.active===false||old.active===false||primary.retiredDuplicate||old.retiredDuplicate||
   !String(evidence||'').trim()||primary.category!==old.category)
   throw Error('確認した商品・同一性の根拠を指定してください');
 if(knownDistinctProducts(primary,old))throw Error('確認済みの別商品は統合できません');
 assertContinuingAvailability(old,primary);
 if(!samePack(old.sourceName||old.name,primary)||!samePack(primary.sourceName||primary.name,old))
   throw Error('販売単位を確認してください');
 if(state.buyers.some(b=>b.fixed?.some(f=>f.productId===oldId)))throw Error('旧商品IDの定期注文を先に確認してください');
 // Prior verified links may lead to the old active ID. Retain all historic
 // IDs, but redirect the already-confirmed aliases to the new active primary.
 const ancestors=state.products.filter(p=>{
   let next=p.retiredDuplicate,seen=new Set([p.id]);
   while(next&&!seen.has(next)){
     if(next===oldId)return true;
     seen.add(next);next=state.products.find(x=>x.id===next)?.retiredDuplicate;
   }
   return false;
 });
 const family=[old,...ancestors];
 // Recheck already retired ancestors too: later edits to the active ID
 // must not silently narrow an earlier confirmed chain or change its pack.
 for(const p of ancestors){
   assertContinuingAvailability(p,primary);
   // A historical label may omit the unit entirely; the existing
   // confirmed relationship is sufficient unless explicit units conflict.
   if(!samePack(p.sourceName||p.name,{name:primary.name,sourceName:primary.sourceName}))throw Error('旧商品履歴の販売単位を確認してください');
 }
 const priorIds=new Set(family.map(p=>p.id));
 if(state.buyers.some(b=>b.fixed?.some(f=>priorIds.has(f.productId))))throw Error('旧商品IDの定期注文を先に確認してください');
 if(family.some(p=>knownDistinctProducts(primary,p)))throw Error('確認済みの別商品は統合できません');
 const aliases=family.flatMap(p=>[p.name,p.sourceName,...(p.verifiedImportNames||[])]).filter(Boolean);
 const keys=new Set(aliases.map(aliasKey));
 if(state.products.some(p=>p.id!==primaryId&&p.id!==oldId&&p.active!==false&&!p.retiredDuplicate&&
     [p.name,p.sourceName,...(p.verifiedImportNames||[])].some(n=>n&&keys.has(aliasKey(n)))))
    throw Error('別の商品にも同じ表記があります。候補の同一性を確認してください');
 state.aliases??={products:{},buyers:{}};state.aliases.products??={};
 for(const key of keys)if(state.aliases.products[key]&&!priorIds.has(state.aliases.products[key])&&state.aliases.products[key]!==primaryId)
   throw Error('既存の商品別名と競合しています');
 primary.verifiedImportNames=[...new Set([...(primary.verifiedImportNames||[]),...aliases])];
 primary.confirmedIdentityHistory=[...(primary.confirmedIdentityHistory||[]),{oldId,evidence:String(evidence).trim(),at:new Date().toISOString()}];
 // Existing aliases can be redirected for future paste; round records still
 // refer to their original IDs and unit prices.
 for(const [key,id] of Object.entries(state.aliases.products))if(priorIds.has(id))state.aliases.products[key]=primaryId;
 for(const key of keys)state.aliases.products[key]=primaryId;
 for(const p of ancestors)p.retiredDuplicate=primaryId;
 old.retiredDuplicate=primaryId;old.active=false;
}

// Explicit, round-local correction after supplier identity has been confirmed.
// Existing individual sale amounts, prior round snapshots, and receipts are
// never rewritten. User approval is required before calling on production.
export function currentSheetGroupPricePlan(state,roundId,{oldId,primaryId,expectedOldPrice,expectedPrice,expectedQuantity}){
 const round=state.rounds.find(r=>r.id===roundId);
 const group=round?.procurementGroups?.find(g=>g.primaryId===primaryId&&g.memberIds.includes(oldId));
 const old=round?.products.find(p=>p.id===oldId),next=round?.products.find(p=>p.id===primaryId);
 const master=state.products.find(p=>p.id===primaryId);
 if(!group||!old||!next||!master||!orderReviewAllowed(state,round))throw Error('未確定の同一商品グループを確認してください');
 if(old.priceSource!=='sheet'||next.priceSource!=='sheet'||master.mode!=='auto'||
    old.price!==expectedOldPrice||next.price!==expectedPrice||price(master)!==expectedPrice||
    (round.priceCorrections||[]).some(x=>x.productId===oldId))
   throw Error('個別価格・既存の価格訂正または現在の価格を確認してください');
 const imports=(state.productImportHistory||[]).filter(h=>h.month===round.date.slice(0,7)).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')));
 const latest=imports.find(h=>(h.products||[]).some(p=>aliasKey(p.name)===aliasKey(master.sourceName||master.name)));
 const history=(latest?.products||[]).filter(p=>aliasKey(p.name)===aliasKey(master.sourceName||master.name));
 if(history.length!==1||history[0].gross!==master.gross||history[0].price!==expectedPrice)
   throw Error('当月の商品表価格を確認してください');
 const quantity=Object.values(round.orders).reduce((n,o)=>n+(o.quantities[oldId]||0),0);
 if(quantity!==expectedQuantity||!(quantity>0)||salesOrderQuantities(state,roundId)[oldId]>0||snackOrderQuantities(state,roundId)[oldId]>0)
   throw Error('旧商品IDの購入者別数量または販売・おやつ注文を再照合してください');
 return {roundId,productId:oldId,quantity,before:expectedOldPrice,after:expectedPrice,delta:quantity*(expectedPrice-expectedOldPrice)};
}
export function applyCurrentSheetGroupPrice(state,roundId,options){
 const plan=currentSheetGroupPricePlan(state,roundId,options);
 confirmLinePrice(state,roundId,plan.productId,plan.after);
 state.rounds.find(r=>r.id===roundId).priceCorrections.at(-1).reason='確認済み同一商品の当月商品表価格';
 return plan;
}
