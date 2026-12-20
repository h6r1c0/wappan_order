import {normalize} from './domain.js';
import {productDisplayName,productImportIdentity} from './product-names.js';

const identity=name=>normalize(productImportIdentity(name));
const legacyImportAliases=new Map([
  ['湯種食パン','7af7810a-19b8-456c-8bbd-7b518fe913b6'],
  ['こしあんぱん','0a92558f-a76b-441a-bc62-939214f292ff'],
  ['りんごデニッシュ','e1e039f7-8342-4a7b-9edc-3ff4afa2369a'],
  ['黒糖ブレッド','brown'],
]);

// Only an explicitly verified spelling is an import alias. Similar names and
// different packs must never become the same accounting product by inference.
export function matchedProduct(products,name){
  const key=identity(name);
  const candidates=products.filter(p=>p.active!==false&&!p.retiredDuplicate&&
    [p.sourceName||p.name,p.name,...(p.verifiedImportNames||[])].some(label=>identity(label)===key));
  if(candidates.length===1)return candidates[0];
  if(candidates.length>1)return null;
  const alias=legacyImportAliases.get(productDisplayName(name));
  return alias ? products.find(p=>p.id===alias&&p.active!==false&&!p.retiredDuplicate) : null;
}
