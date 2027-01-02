import {initialState,newRound,validate} from '../src/domain.js';
import {makeCatalog} from './catalog.js';
import {fixedSnapshot} from './import.js';
export const demoNow=Date.parse('2027-01-12T09:00:00+09:00');
export function fixture(){
 const state=initialState(),date='2027-01-29';
 state.products=[
 ['walnut','くるみパン 2個入り',340,'パン'],['heidi','ハイジの白パン 3個入り',370,'パン'],['melon','メロンパン 1個',170,'パン'],
 ['cookie','バタークッキー 60g',420,'焼き菓子'],['scone','豆乳スコーン 4個入り',420,'焼き菓子'],
 ['special','くるみパン 1個入り',180,'パン'],['wish','りんごデニッシュ 1個',210,'パン'],
 ['season','季節のお楽しみパン 2個入り',360,'パン'],
 ].map(([id,name,manual,category])=>({id,name,manual,category,mode:'manual',cost:100,gross:null,active:true,lifecycle:id==='season'?'once':'permanent',...(id==='season'?{importMonth:'2026-12'}:{})}));
 state.buyers=[{id:'sample-a',name:'購入者A',active:true,fixed:[{productId:'walnut',qty:1}]},{id:'sample-b',name:'購入者B',active:true,fixed:[{productId:'cookie',qty:1}]}];
 state.productImports=['2027-01'];
 const r=newRound(state,date,false,true);r.id='demo-round';state.rounds=[r];
 state.supplierTemplates=[{id:'demo-bread',name:'架空パン注文票',kind:'bread',month:'2027-01',pdf:'demo',rows:[{id:'h',name:'ハイジの白パン 3個入り',y:100,qtyX:300},{id:'w',name:'くるみパン 2個入り',y:120,qtyX:300},{id:'m',name:'メロンパン 1個',y:140,qtyX:300}]},{id:'demo-sweets',name:'架空焼き菓子注文票',kind:'sweets',month:'2027-01',pdf:'demo',rows:[{id:'c',name:'バタークッキー 60g',y:100,qtyX:300},{id:'s',name:'豆乳スコーン 4個入り',y:120,qtyX:300}]}];
 const catalog=makeCatalog(state,r,{catalogId:'demo-catalog',version:1,specialOnlyIds:['special'],now:demoNow});validate(state);
 return {state,portal:{catalog,orders:{},requests:{},history:[]},fixed:fixedSnapshot(state,r,catalog),revision:0,now:demoNow};
}
