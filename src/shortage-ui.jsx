import React, {useState} from 'react';
import {shortageRecipients, fairAllocation, applyShortage, shortageMessage, updateDeliveryStatus} from './shortages';
import {deliveryTotals} from './commerce';
import {useApp, Button, Field, Qty, copyText} from './ui';
import {productDisplayName} from './product-names.js';

export function Shortage({round:r}) {
  const {state,save,notify}=useApp();
  const [productId,setProductId]=useState(''), [received,setReceived]=useState(null);
  const [choice,setChoice]=useState(r.shortageConfirmation || '');
  const [method,setMethod]=useState('manual'), [allocations,setAllocations]=useState({}), [review,setReview]=useState(false);
  const rows=productId ? shortageRecipients(state,r,productId) : [];
  const repeatedBuyer=new Set(rows.filter(p=>p.kind==='buyer').map(p=>p.buyerId)).size!==rows.filter(p=>p.kind==='buyer').length;
  const ordered=rows.reduce((n,p)=>n+p.qty,0), allocated=rows.reduce((n,p)=>n+(allocations[p.key]||0),0);
  const reset=id=>{setProductId(id);setReceived(null);setAllocations({});setReview(false);setMethod('manual');};
  const valid=received!=null && received<ordered && allocated===received;
  const latest=[...new Map((r.shortages||[]).map(x=>[x.productId,x])).values()];
  return <section className="shortage-check">
    <h3>欠品確認</h3>
    {!r.shortageConfirmation&&<p role="status" className="shortage-unchecked">未確認：納品時に欠品の有無を確認してください。</p>}
    <div className="shortage-choice">
      {r.shortageConfirmation==='none'?<strong role="status">✓ 欠品なし確認済み</strong>:<Button secondary disabled={latest.length>0} onClick={async()=>{
        if(await save(s=>{const round=s.rounds.find(x=>x.id===r.id);round.shortageConfirmation='none';round.shortageReviewComplete=true;updateDeliveryStatus(round);},'欠品なしを確認'))setChoice('none');
      }}>欠品なしを確認</Button>}
      {r.shortageConfirmation!=='yes'&&<button type="button" className="text-action" aria-expanded={choice==='yes'} onClick={()=>setChoice(choice==='yes'?r.shortageConfirmation||'':'yes')}>欠品がある場合 ›</button>}
    </div>
    {choice==='yes'&&r.shortageConfirmation!=='yes'&&<div className="shortage-save"><Button onClick={async()=>{
      if(await save(s=>{const round=s.rounds.find(x=>x.id===r.id);round.shortageConfirmation='yes';round.shortageReviewComplete=false;updateDeliveryStatus(round);},'欠品ありを確認'))setChoice('yes');
    }}>欠品ありとして明細へ進む</Button><button type="button" className="text-action" onClick={()=>setChoice(r.shortageConfirmation||'')}>戻る</button></div>}
    {r.shortageConfirmation==='yes' && <div className="shortage-editor">
      <Field label="欠品商品"><select value={productId} onChange={e=>reset(e.target.value)}>
        <option value="">商品を選ぶ</option>{deliveryTotals(state,r).map(p=><option key={p.id} value={p.id}>{productDisplayName(p.name)}</option>)}
      </select></Field>
      {productId && <>
        <div className="shortage-arrival"><span>注文 <strong>{ordered}個</strong></span>
          <Field label="実入荷数"><input aria-label="実入荷数" type="number" inputMode="numeric" min="0" max={ordered-1} step="1" value={received??''}
            onChange={e=>{setReceived(e.target.value===''?null:Math.max(0,Math.min(ordered-1,Math.floor(Number(e.target.value)||0))));setReview(false);setAllocations({});}}/></Field>
          <span>不足 <strong>{received==null?'—':ordered-received}個</strong></span></div>
        {received!=null && <>
          {!review && <div className="segmented" role="group" aria-label="配分方法">
            <button type="button" className={method==='manual'?'selected':''} onClick={()=>setMethod('manual')}>手動で配分</button>
            <button type="button" disabled={repeatedBuyer} className={method==='lottery'?'selected':''} onClick={()=>{setMethod('lottery');setAllocations({});}}>公平抽選</button>
          </div>}
          {repeatedBuyer&&<small>同じ購入者に複数の注文記録があるため、手動配分で確認してください。</small>}
          <h4>{review?'配分結果を確認':'実渡し数'}</h4>
          {rows.map(p=><div className="shortage-recipient" key={p.key}><span>{p.name}{p.productId&&<small>{r.products.find(x=>x.id===p.productId)?.name}</small>}<small>注文 {p.qty}個</small></span>
            {review ? <strong>{allocations[p.key]||0} / {p.qty}個</strong> :
              method==='manual'||p.kind!=='buyer' ? <Qty label={`${p.name} 実渡し数`} value={allocations[p.key]||0}
                max={Math.min(p.qty,received-allocated+(allocations[p.key]||0))}
                onChange={n=>setAllocations({...allocations,[p.key]:n})}/> : <span>抽選対象</span>}
          </div>)}
          {method==='lottery'&&!review && <Button disabled={allocated>received||received-allocated>rows.filter(p=>p.kind==='buyer').reduce((n,p)=>n+p.qty,0)}
            onClick={()=>{setAllocations({...allocations,...fairAllocation(rows.filter(p=>p.kind==='buyer'),received-allocated)});setReview(true);}}>抽選して結果を確認</Button>}
          {method==='manual'&&!review && <Button disabled={!valid} onClick={()=>setReview(true)}>配分結果を確認</Button>}
          <p className="shortage-total">配分 {allocated}個 ／ 実入荷 {received}個</p>
          {review && <div className="actions"><button type="button" className="text-action" onClick={()=>{setReview(false);setMethod('manual');}}>配分を編集 ›</button>
            <Button disabled={!valid||r.status==='入力中'} onClick={async()=>{
              const complete=Object.fromEntries(rows.map(p=>[p.key,allocations[p.key]||0]));
              if(await save(s=>applyShortage(s,r.id,productId,received,complete,method,rows),'欠品配分を確定'))reset('');
            }}>この配分で確定</Button></div>}
        </>}
      </>}
      {latest.map(record=><details className="shortage-result" key={record.id} open>
        <summary>{record.product.name}　入荷{record.received}／注文{record.ordered}</summary>
        {record.allocations.map(p=><div className="shortage-recipient" key={p.key}><span>{p.name}</span><span>実渡し {p.delivered} ／ 欠品 {p.shortage}</span></div>)}
        <details><summary>欠品連絡文</summary>{record.allocations.filter(p=>p.kind==='buyer'&&p.shortage>0).map(p=><div key={p.key} className="shortage-message">
          <textarea aria-label={`${p.name}への欠品連絡文`} readOnly value={shortageMessage(record,p)}/>
          <button type="button" className="text-action" onClick={async()=>{try{await copyText(shortageMessage(record,p));notify('連絡文をコピーしました');}catch(e){notify(e.message);}}}>コピー</button>
        </div>)}</details>
      </details>)}
      {latest.length>0&&!r.shortageReviewComplete && <Button secondary onClick={()=>save(s=>{const round=s.rounds.find(x=>x.id===r.id);round.shortageReviewComplete=true;updateDeliveryStatus(round);},'欠品確認完了')}>すべての欠品処理を確認</Button>}
    </div>}
  </section>;
}
