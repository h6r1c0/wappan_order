import React,{useState} from 'react';
import {transferOrderToSales,correctOrderToSalesTransfer} from './commerce.js';
import {useApp,Modal,Button,Field} from './ui.jsx';
import {yen} from './domain.js';

export function OrderTransfer({sourceRound,buyerId,product,onClose}){
  const {state,save}=useApp();
  const order=sourceRound.orders[buyerId];
  const available=(order?.deliveredQuantities?.[product.id]??order?.quantities[product.id]??0)-
    (order?.transferredQuantities?.[product.id]||0);
  const destinations=state.rounds.filter(r=>r.test===sourceRound.test&&r.date>=sourceRound.date)
    .sort((a,b)=>a.date.localeCompare(b.date));
  const [destinationRoundId,setDestination]=useState(sourceRound.id),[quantity,setQuantity]=useState(1),[reason,setReason]=useState(''),
    [confirmedCost,setConfirmedCost]=useState('');
  return <Modal title="個人注文から販売用へ振替" onClose={onClose}>
    <p>{product.name} ／ 元の注文 {order?.quantities[product.id]||0}個 ／ 振替可能 {available}個</p>
    <p>元の注文数と仕入実績を残し、この方の請求対象から振替数を外します。販売先が決まったら振替先の販売用在庫から記録します。</p>
    {product.cost==null&&<p className="notice">仕入単価は未確定です。元の納品書で確認できた場合だけ入力してください。未入力でも振替履歴は保存できますが、利益は確定しません。</p>}
    <form onSubmit={async e=>{e.preventDefault();if(await save(s=>transferOrderToSales(s,{sourceRoundId:sourceRound.id,destinationRoundId,buyerId,productId:product.id,qty:Number(quantity),reason,
      confirmedCost:confirmedCost===''?null:Number(confirmedCost)}),
      '個人注文から販売用へ振替'))onClose();}}>
      <Field label="振替先の注文回"><select value={destinationRoundId} onChange={e=>setDestination(e.target.value)}>
        {destinations.map(r=><option key={r.id} value={r.id}>{r.date}{r.id===sourceRound.id?'（同じ回）':''}</option>)}
      </select></Field>
      <Field label="振替する数量" type="number" min="1" max={available} value={quantity} onChange={e=>setQuantity(e.target.value)} required />
      <Field label="振替理由" value={reason} onChange={e=>setReason(e.target.value)} required />
      {product.cost==null&&<Field label="元の納品書で確認した仕入単価（任意）" type="number" min="0" value={confirmedCost} onChange={e=>setConfirmedCost(e.target.value)} />}
      <p>振替先では追加発注に含めません。販売価格 {yen(product.price)} ／ 仕入単価 {product.cost==null?'未確認':yen(product.cost)}</p>
      <Button type="submit" disabled={!available}>振替を保存</Button>
    </form>
  </Modal>;
}

export function OrderTransferHistory({sourceRound,buyerId,product}){
  const {state,save}=useApp();
  const records=(state.orderTransfers||[]).filter(x=>x.sourceRoundId===sourceRound.id&&x.buyerId===buyerId&&x.productId===product.id);
  const [editing,setEditing]=useState(null),[quantity,setQuantity]=useState(0),[reason,setReason]=useState('');
  return <>{records.map(record=>{
    const destination=state.rounds.find(r=>r.id===record.destinationRoundId);
    return <div className="order-transfer-history" key={record.id}>
      <small>販売用へ振替 {record.qty}個 → {destination?.date} ／ {record.reason}{record.qty===0?'（取消済み）':''}</small>
      {record.qty>0&&<button type="button" className="text-action" onClick={()=>{setEditing(record.id);setQuantity(record.qty);setReason('');}}>数量を訂正・取消 ›</button>}
      {editing===record.id&&<form onSubmit={async e=>{e.preventDefault();if(await save(s=>correctOrderToSalesTransfer(s,record.id,Number(quantity),reason),'個人注文から販売用への振替を訂正'))setEditing(null);}}>
        <Field label="訂正後の数量（取消は0）" type="number" min="0" value={quantity} onChange={e=>setQuantity(e.target.value)} required />
        <Field label="訂正理由" value={reason} onChange={e=>setReason(e.target.value)} required />
        <Button type="submit">訂正を保存</Button>
      </form>}
    </div>;
  })}</>;
}
