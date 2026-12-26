import {samePack,aliasKey} from './line-import.js';
// Only an explicitly confirmed master relationship. Historical IDs and every
// round's snapshot remain unchanged. A fixed order referencing the old ID must
// be reviewed separately; do not silently retire it.
export function retireConfirmedMasterDuplicate(state,{primaryId,oldId,evidence}){
 const primary=state.products.find(p=>p.id===primaryId),old=state.products.find(p=>p.id===oldId);
 if(!primary||!old||oldId===primaryId||primary.active===false||old.active===false||primary.retiredDuplicate||old.retiredDuplicate||
   !String(evidence||'').trim()||primary.category!==old.category)
   throw Error('確認した商品・同一性の根拠を指定してください');
 if(!samePack(old.sourceName||old.name,primary)||!samePack(primary.sourceName||primary.name,old))
   throw Error('販売単位を確認してください');
 if(state.buyers.some(b=>b.fixed?.some(f=>f.productId===oldId)))throw Error('旧商品IDの定期注文を先に確認してください');
 const aliases=[old.name,old.sourceName,...(old.verifiedImportNames||[])].filter(Boolean);
 const keys=new Set(aliases.map(aliasKey));
 if(state.products.some(p=>p.id!==primaryId&&p.id!==oldId&&p.active!==false&&!p.retiredDuplicate&&
     [p.name,p.sourceName,...(p.verifiedImportNames||[])].some(n=>n&&keys.has(aliasKey(n)))))
    throw Error('別の商品にも同じ表記があります。候補の同一性を確認してください');
 state.aliases??={products:{},buyers:{}};state.aliases.products??={};
 for(const key of keys)if(state.aliases.products[key]&&![oldId,primaryId].includes(state.aliases.products[key]))
   throw Error('既存の商品別名と競合しています');
 primary.verifiedImportNames=[...new Set([...(primary.verifiedImportNames||[]),...aliases])];
 primary.confirmedIdentityHistory=[...(primary.confirmedIdentityHistory||[]),{oldId,evidence:String(evidence).trim(),at:new Date().toISOString()}];
 // Existing aliases can be redirected for future paste; round records still
 // refer to their original IDs and unit prices.
 for(const [key,id] of Object.entries(state.aliases.products))if(id===oldId)state.aliases.products[key]=primaryId;
 for(const key of keys)state.aliases.products[key]=primaryId;
 old.retiredDuplicate=primaryId;old.active=false;
}
