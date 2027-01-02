// Draft texts for staff review only. No LINE calls, no accounting writes.
// Source quantities come from the existing shortage record or explicit
// reviewed correction; a sale price difference is not itself a cash movement.
import {yen} from '../src/domain.js';
export function correctionNotice({name,product,date,beforeQty,afterQty,beforePrice,afterPrice,confirmed=false,billingStatus='unknown',settlementText=''}){
 if(!name||!product||!date||!Number.isSafeInteger(beforeQty)||beforeQty<0||!Number.isSafeInteger(afterQty)||afterQty<0)throw Error('連絡対象・注文数量を確認してください');
 const lines=[name+'さん',date.replaceAll('-','/')+'着の「'+product+'」についてご連絡します。'];
 if(beforeQty!==afterQty)lines.push(confirmed?`ご注文 ${beforeQty}販売単位のうち、${afterQty}販売単位のお渡しとなります。`:`ご注文 ${beforeQty}販売単位から${afterQty}販売単位に変更となる可能性があります。確定次第お知らせします。`);
 if(beforePrice!==afterPrice)lines.push(confirmed?'販売単価：'+yen(beforePrice)+' → '+yen(afterPrice)+'。':'販売単価が変更となる可能性があります（'+yen(beforePrice)+' → '+yen(afterPrice)+'の見込み）。');
 if(confirmed&&billingStatus==='unpaid-confirmed'&&beforePrice!=null&&afterPrice!=null)lines.push('この商品の変更後の金額は '+yen(afterQty*afterPrice)+' です。');
 else if(confirmed&&billingStatus==='settled-reviewed'&&settlementText.trim())lines.push(settlementText.trim());
 else lines.push('請求・お支払いへの反映は確認後にお知らせします。');
 lines.push('よろしくお願いいたします。');return lines.join('\n');
}
export function shortageNotices(record,{financialReview={}}={}){
 return record.allocations.filter(a=>a.kind==='buyer'&&a.shortage>0).map(a=>{
  const review=financialReview[a.buyerId]||{};
  return {buyerId:a.buyerId,text:correctionNotice({name:a.name,product:record.product.name,date:record.date,beforeQty:a.qty,afterQty:a.delivered,beforePrice:record.product.price,afterPrice:record.product.price,confirmed:true,billingStatus:review.status,settlementText:review.text})};
 });
}
