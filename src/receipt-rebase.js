import {validate} from './domain.js';
import {upgrade} from './commerce.js';
import {receiptIntent} from './save-recovery.js';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const onlyReceipt=(before,after,intent)=>{
  if(!intent || !same(Object.keys(before),Object.keys(after)))return false;
  for(const key of Object.keys(before)){
    if(key==='collectionEntries'){
      if(!same(before[key],after[key].filter(e=>e.id!==intent.id)) ||
        after[key].filter(e=>e.id===intent.id).length!==1)return false;
    }else if(key==='collectionAllocations'){
      const added=after[key].filter(a=>!before[key].some(old=>old.id===a.id));
      if(added.length>1 || !same(before[key],after[key].filter(a=>!added.some(x=>x.id===a.id))) ||
        added.some(a=>a.entryId!==intent.id))return false;
    }else if(!same(before[key],after[key]))return false;
  }
  return true;
};

// Retry only a single, unchanged cash fact after checking the latest claims.
// An unrelated workspace edit is safe to keep; a changed claim or amount is not.
export function rebaseReceipt(before,after,intent,latest,change){
  if(!onlyReceipt(before,after,intent))return null;
  const candidate=structuredClone(latest);
  try{change(candidate);upgrade(candidate);validate(candidate);}catch{return null;}
  const fresh=receiptIntent(latest,candidate);
  if(!onlyReceipt(latest,candidate,fresh) ||
    !['requestId','buyerId','roundId','itemId','received','date'].every(key=>fresh[key]===intent[key]))return null;
  return candidate;
}
