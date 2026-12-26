import React,{useState} from 'react';
import {Button,Field,Qty,useApp} from './ui.jsx';
import {productChoiceName} from './product-names.js';
import {procurementMembers} from './procurement-groups.js';
import {reviewQuantity,changeReviewQuantity} from './order-review.js';
export function OrderReviewEditor({round,total,onClose}){
  const {state,save}=useApp();
  const members=procurementMembers(round,total.id);
  const [kind,setKind]=useState(''),[buyerId,setBuyerId]=useState(''),[memberChoice,setMemberChoice]=useState(''),[change,setChange]=useState(null);
  const hasContext=kind&&(kind!=='personal'||buyerId);
  const existing=hasContext?members.filter(id=>reviewQuantity(state,round,kind,id,buyerId)>0):[];
  const productId=existing.length===1?existing[0]:existing.length>1?memberChoice:total.id;
  const ready=hasContext&&productId;
  const previous=ready?reviewQuantity(state,round,kind,productId,buyerId):0,quantity=change?.quantity??previous;
  const buyers=state.buyers.filter(b=>(!b.testOnly||round.test)&&(b.active!==false||round.orders[b.id])).sort((a,b)=>Number(members.some(id=>round.orders[b.id]?.quantities[id]>0))-Number(members.some(id=>round.orders[a.id]?.quantities[id]>0)));
  const reset=()=>{setChange(null);setMemberChoice('');};
  return <div className="review-quantity-editor">
    <Field label="訂正する注文区分"><select aria-label="訂正する注文区分" value={kind} onChange={e=>{setKind(e.target.value);setBuyerId('');reset();}}><option value="">区分を選ぶ</option><option value="personal">個人注文</option><option value="sales">販売用</option><option value="snack">おやつ用</option></select></Field>
    {kind==='personal'&&<Field label="購入者"><select aria-label="購入者" value={buyerId} onChange={e=>{setBuyerId(e.target.value);reset();}}><option value="">購入者を選ぶ</option>{buyers.map(b=><option key={b.id} value={b.id}>{b.name}（現在 {members.reduce((n,id)=>n+(round.orders[b.id]?.quantities[id]||0),0)}）</option>)}</select></Field>}
    {existing.length>1&&<Field label="元の注文商品（販売価格は維持）"><select aria-label="元の注文商品（販売価格は維持）" value={memberChoice} onChange={e=>{setMemberChoice(e.target.value);setChange(null);}}><option value="">元の商品を選ぶ</option>{existing.map(id=>{const p=round.products.find(p=>p.id===id);return <option key={id} value={id}>{p.name}／{p.price==null?'価格未確認':p.price+'円'}</option>;})}</select></Field>}
    {ready&&<><p>{productChoiceName(round.products.find(p=>p.id===productId))}：現在 {previous} → 変更後 {quantity}</p>
      <Qty label="変更後の注文数量" value={quantity} min={0} onChange={n=>setChange({quantity:n,previous:change?.previous??previous})}/>
      <strong aria-live="polite">発注合計 {total.qty} → {total.qty+quantity-previous}個</strong>
      <Button disabled={quantity===previous||change?.previous!==previous} onClick={async()=>{if(await save(s=>changeReviewQuantity(s,round.id,{kind,buyerId,productId,previous:change.previous,quantity}),'発注確認から注文数量を訂正'))onClose();}}>注文数量を保存</Button></>}
    <button type="button" className="text-action" onClick={onClose}>取消</button>
  </div>;
}
