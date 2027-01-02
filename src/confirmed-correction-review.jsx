import React,{useState} from 'react';
import {Button,Field,Check,Modal,useApp} from './ui.jsx';
import {yen} from './domain.js';
import {confirmedCorrectionEligibility,previewConfirmedGroupCorrection} from './confirmed-correction.js';

// Development preview. Only the explicit fake-backend fixture can supply a
// save callback; no production entry point or DB migration is enabled.
export function ConfirmedCorrectionReview({round}){
 const {state,revision,isolatedCorrectionSave,saving}=useApp();
 const [opened,setOpened]=useState(false),[oldId,setOld]=useState(''),[primaryId,setPrimary]=useState('');
 const [name,setName]=useState(''),[evidence,setEvidence]=useState(''),[changePrice,setChangePrice]=useState(false);
 const [preview,setPreview]=useState(null),[problem,setProblem]=useState('');
 const [reason,setReason]=useState(''),[intent,setIntent]=useState(null),[done,setDone]=useState(null),[uncertain,setUncertain]=useState(false),[previewRevision,setPreviewRevision]=useState(null);
 const gate=confirmedCorrectionEligibility(state,round.id);
 const update=fn=>v=>{fn(v);setPreview(null);setProblem('');setIntent(null);setUncertain(false);setDone(null);};
 const old=round.products.find(p=>p.id===oldId),primary=round.products.find(p=>p.id===primaryId);
 const quantity=Object.values(round.orders||{}).reduce((sum,o)=>sum+(o.quantities[oldId]||0),0);
 const options=()=>({oldId,primaryId,name,evidence,priceCorrection:changePrice?{
  expectedOldPrice:old?.price,expectedPrice:primary?.price,expectedQuantity:quantity}:null});
 const calculate=()=>{try{setPreview(previewConfirmedGroupCorrection(state,round.id,options()));setPreviewRevision(revision);setIntent(null);setProblem('');}
  catch(e){setPreview(null);setProblem(e.message);}};
 let visiblePreview=null,stale=false;
 if(preview){try{const latest=previewConfirmedGroupCorrection(state,round.id,options());
  if(JSON.stringify(latest)===JSON.stringify(preview))visiblePreview=preview;else stale=true;
 }catch{stale=true;}}
 const display=p=>p?.price==null?'未確認':yen(p.price);
 const choice=p=>p.name+' ／ '+display(p);
 const close=()=>{if(uncertain||saving)return;setOpened(false);setReason('');setIntent(null);setDone(null);setUncertain(false);setOld('');setPrimary('');setName('');setEvidence('');setChangePrice(false);setPreview(null);setProblem('');};
 const confirmSave=async()=>{
  if(!isolatedCorrectionSave||saving||done)return;
  const next=intent||{roundId:round.id,options:options(),expectedPreview:visiblePreview,expectedRevision:previewRevision,reason:reason.trim(),requestId:crypto.randomUUID()};
  setIntent(next);setProblem('');
  try{const saved=await isolatedCorrectionSave(next);setDone(saved);setUncertain(false);}
  catch(e){setProblem(e.message);setUncertain(!!e.uncertain);}
 };
 return <>
  <button type="button" className="text-action" onClick={()=>setOpened(true)}>確定後の訂正内容を確認 ›</button>
  {opened&&<Modal title={isolatedCorrectionSave?"隔離：確定後の訂正":"確定後の訂正内容（確認のみ）"} onClose={close} closeMessage="訂正の確認入力を閉じますか？">
   <p className="notice">{isolatedCorrectionSave?"架空データの隔離保存試験です。本番には反映しません。":"確認用の試作です。保存・発注・請求は変更しません。"}</p>
   {done&&<p role="status">訂正を保存し、再読込で確認しました。訂正ID：{done.id}</p>}
   {done?null:!gate.allowed?<div role="status"><strong>この段階では限定訂正できません</strong><ul>{gate.blockers.map(x=><li key={x}>{x}</li>)}</ul></div>:<>
    <fieldset disabled={saving||uncertain} style={{border:0,padding:0,minWidth:0,margin:0}}>
    <Field label="旧商品"><select aria-label="旧商品" value={oldId} onChange={e=>update(setOld)(e.target.value)}><option value="">選択してください</option>{round.products.map(p=><option key={p.id} value={p.id}>{choice(p)}</option>)}</select></Field>
    <Field label="集約先の商品"><select aria-label="集約先の商品" value={primaryId} onChange={e=>update(setPrimary)(e.target.value)}><option value="">選択してください</option>{round.products.filter(p=>p.id!==oldId).map(p=><option key={p.id} value={p.id}>{choice(p)}</option>)}</select></Field>
    <Field label="発注時に表示する商品名" value={name} onChange={e=>update(setName)(e.target.value)}/>
    <Field label="同一商品と確認した根拠"><textarea aria-label="同一商品と確認した根拠" value={evidence} onChange={e=>update(setEvidence)(e.target.value)}/></Field>
    <Check label="当月商品表の価格も訂正する" checked={changePrice} onChange={update(setChangePrice)}/>
    {changePrice&&old&&primary&&<p>旧単価 {display(old)} → 新単価 {display(primary)} ／ 個人注文 {quantity}販売単位。商品表との一致を確認します。</p>}
    <Button onClick={calculate} disabled={!oldId||!primaryId||oldId===primaryId||!name.trim()||!evidence.trim()}>訂正内容を確認</Button>
    </fieldset>
    {problem&&<p role="alert">{problem}</p>}
    {stale&&<p role="alert">確認対象が変わりました。もう一度確認してください。</p>}
    {visiblePreview&&<section className="supplier-preview-result" aria-label="訂正の確認結果">
     <h3>発注集約の確認</h3>
     <p>{visiblePreview.before.map(x=>x.name+' '+x.qty+'個').join(' ＋ ')} → {visiblePreview.after[0].name} {visiblePreview.quantities.qty}個</p>
     <p>個人 {visiblePreview.quantities.personal} ／ 販売 {visiblePreview.quantities.sales} ／ おやつ {visiblePreview.quantities.snack}（数量不変）</p>
     <h3>購入者別の変更</h3>
     {visiblePreview.buyers.map(x=><p key={x.buyerId+':'+x.productId}>{x.name}　{round.products.find(p=>p.id===x.productId)?.name}　{x.quantity}個　{display({price:x.beforePrice})} → {display({price:x.afterPrice})}（差額 {x.delta==null?'未確認':yen(x.delta)}）</p>)}
     <p>販売単価の差額合計：{yen(visiblePreview.price?.delta||0)}。仕入原価・注文確定状態・元の商品IDは保持します。</p>
     {isolatedCorrectionSave?<><Field label="訂正理由"><textarea aria-label="訂正理由" disabled={saving||uncertain} value={reason} onChange={e=>{setReason(e.target.value);setIntent(null);}}/></Field>
       <Button disabled={saving||!reason.trim()||revision!==previewRevision&&!uncertain} onClick={confirmSave}>{uncertain?"同じ訂正IDで再照合":"隔離データに訂正を保存"}</Button></>:<p>保存機能は未接続です。</p>}
    </section>}
    {uncertain&&!visiblePreview&&<Button onClick={confirmSave} disabled={saving}>同じ訂正IDで再照合</Button>}
   </>}
  </Modal>}
 </>;
}
