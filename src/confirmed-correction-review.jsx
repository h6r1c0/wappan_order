import React,{useState} from 'react';
import {Button,Field,Check,Modal,useApp} from './ui.jsx';
import {yen} from './domain.js';
import {confirmedCorrectionEligibility,previewConfirmedGroupCorrection} from './confirmed-correction.js';

// Development preview only. No save callback, database call or production
// entry point until the dedicated database transition is complete.
export function ConfirmedCorrectionReview({round}){
 const {state}=useApp();
 const [opened,setOpened]=useState(false),[oldId,setOld]=useState(''),[primaryId,setPrimary]=useState('');
 const [name,setName]=useState(''),[evidence,setEvidence]=useState(''),[changePrice,setChangePrice]=useState(false);
 const [preview,setPreview]=useState(null),[problem,setProblem]=useState('');
 const gate=confirmedCorrectionEligibility(state,round.id);
 const update=fn=>v=>{fn(v);setPreview(null);setProblem('');};
 const old=round.products.find(p=>p.id===oldId),primary=round.products.find(p=>p.id===primaryId);
 const quantity=Object.values(round.orders||{}).reduce((sum,o)=>sum+(o.quantities[oldId]||0),0);
 const options=()=>({oldId,primaryId,name,evidence,priceCorrection:changePrice?{
  expectedOldPrice:old?.price,expectedPrice:primary?.price,expectedQuantity:quantity}:null});
 const calculate=()=>{try{setPreview(previewConfirmedGroupCorrection(state,round.id,options()));setProblem('');}
  catch(e){setPreview(null);setProblem(e.message);}};
 let visiblePreview=null,stale=false;
 if(preview){try{const latest=previewConfirmedGroupCorrection(state,round.id,options());
  if(JSON.stringify(latest)===JSON.stringify(preview))visiblePreview=preview;else stale=true;
 }catch{stale=true;}}
 const display=p=>p?.price==null?'未確認':yen(p.price);
 const choice=p=>p.name+' ／ '+display(p);
 const close=()=>{setOpened(false);setOld('');setPrimary('');setName('');setEvidence('');setChangePrice(false);setPreview(null);setProblem('');};
 return <>
  <button type="button" className="text-action" onClick={()=>setOpened(true)}>確定後の訂正内容を確認 ›</button>
  {opened&&<Modal title="確定後の訂正内容（確認のみ）" onClose={close} closeMessage="訂正の確認入力を閉じますか？">
   <p className="notice">確認用の試作です。保存・発注・請求は変更しません。</p>
   {!gate.allowed?<div role="status"><strong>この段階では限定訂正できません</strong><ul>{gate.blockers.map(x=><li key={x}>{x}</li>)}</ul></div>:<>
    <Field label="旧商品"><select aria-label="旧商品" value={oldId} onChange={e=>update(setOld)(e.target.value)}><option value="">選択してください</option>{round.products.map(p=><option key={p.id} value={p.id}>{choice(p)}</option>)}</select></Field>
    <Field label="集約先の商品"><select aria-label="集約先の商品" value={primaryId} onChange={e=>update(setPrimary)(e.target.value)}><option value="">選択してください</option>{round.products.filter(p=>p.id!==oldId).map(p=><option key={p.id} value={p.id}>{choice(p)}</option>)}</select></Field>
    <Field label="発注時に表示する商品名" value={name} onChange={e=>update(setName)(e.target.value)}/>
    <Field label="同一商品と確認した根拠"><textarea aria-label="同一商品と確認した根拠" value={evidence} onChange={e=>update(setEvidence)(e.target.value)}/></Field>
    <Check label="当月商品表の価格も訂正する" checked={changePrice} onChange={update(setChangePrice)}/>
    {changePrice&&old&&primary&&<p>旧単価 {display(old)} → 新単価 {display(primary)} ／ 個人注文 {quantity}販売単位。商品表との一致を確認します。</p>}
    <Button onClick={calculate} disabled={!oldId||!primaryId||oldId===primaryId||!name.trim()||!evidence.trim()}>訂正内容を確認</Button>
    {problem&&<p role="alert">{problem}</p>}
    {stale&&<p role="alert">確認対象が変わりました。もう一度確認してください。</p>}
    {visiblePreview&&<section className="supplier-preview-result" aria-label="訂正の確認結果">
     <h3>発注集約の確認</h3>
     <p>{visiblePreview.before.map(x=>x.name+' '+x.qty+'個').join(' ＋ ')} → {visiblePreview.after[0].name} {visiblePreview.quantities.qty}個</p>
     <p>個人 {visiblePreview.quantities.personal} ／ 販売 {visiblePreview.quantities.sales} ／ おやつ {visiblePreview.quantities.snack}（数量不変）</p>
     <h3>購入者別の変更</h3>
     {visiblePreview.buyers.map(x=><p key={x.buyerId+':'+x.productId}>{x.name}　{round.products.find(p=>p.id===x.productId)?.name}　{x.quantity}個　{display({price:x.beforePrice})} → {display({price:x.afterPrice})}（差額 {x.delta==null?'未確認':yen(x.delta)}）</p>)}
     <p>販売単価の差額合計：{yen(visiblePreview.price?.delta||0)}。仕入原価・注文確定状態・元の商品IDは保持します。</p>
     <p>保存機能は未接続です。</p>
    </section>}
   </>}
  </Modal>}
 </>;
}
