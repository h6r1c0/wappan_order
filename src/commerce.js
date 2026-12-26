import {procurementGroup} from './procurement-groups.js';
import {receivedQuantity} from './shortages.js';
import {snackPurposeQuantity} from './snack-billing.js';
import {initializeSupplierLegacyPaid} from './cash-settlement.js';
// Shared delivery identity; transfers retain origin, never purchase twice.
const sum = xs => xs.reduce((a,b)=>a+b,0);
const requireInt = (v,label,positive=false) => { if(!Number.isSafeInteger(v)||v<(positive?1:0)||v>100000000) throw Error(`${label}を確認してください`); };
export function delivery(s,date,test=false) {
  let r=s.rounds.find(r=>r.date===date && r.test===test);
  if(!r) {r={id:crypto.randomUUID(),date,test,status:'入力中',note:'',products:[],orders:{},planned:null,invoice:null,eventIds:[],stockIds:[]};s.rounds.push(r);}
  return r;
}
export function upgrade(s) {
  s.markets ??=[];s.bundles??=[];s.bundleSales??=[];s.otherSales??=[];s.externalDestinations??=[];s.aliases??={products:{},buyers:{}};s.productImports??=[];s.collectionEntries??=[];s.receivableItems??=[];s.collectionReconciliations??=[];s.orderTransfers??=[];
  for(const sale of s.sales){
    sale.destinationType??=sale.pending?'unknown':sale.paid?'external':'buyer';
    sale.paymentStatus??=sale.pending?'unconfirmed':sale.paid?'paid':'later';
    if(sale.destinationType==='external'){
      sale.destinationName??=(sale.buyerName==='その場で支払い済み'?'外部販売（名称未入力）':sale.buyerName)||'外部販売（名称未入力）';
      if(!s.externalDestinations.includes(sale.destinationName))s.externalDestinations.push(sale.destinationName);
    }
  }
  for(const e of s.events){
    const linked=s.rounds.find(r=>r.eventIds.includes(e.id));
    e.roundId??=linked?.id || delivery(s,e.deliveryDate||e.date,e.test).id;
  }
  for(const st of s.stocks){
    const linked=s.rounds.find(r=>r.stockIds.includes(st.id));
    st.roundId??=linked?.id||s.events.find(e=>e.id===st.eventId)?.roundId||delivery(s,st.date,st.test).id;
    st.channel??='onsite';st.depth??=0;
  }
  syncDeliveryLinks(s);initializeSupplierLegacyPaid(s);s.schema=2;return s;
}
export function syncDeliveryLinks(s){
  for(const r of s.rounds){
    r.eventIds=s.events.filter(e=>e.roundId===r.id).map(e=>e.id);
    r.stockIds=s.stocks.filter(st=>st.roundId===r.id&&!st.eventId&&!st.sourceStockId&&!st.sourceOrderTransferId).map(st=>st.id);
  }
}
export const bundleUsed = (s,id) => sum((s.bundleSales||[]).filter(x=>!x.void).flatMap(x=>x.components.filter(c=>c.stockId===id).map(c=>c.qty*x.qty)));
export const movedOut = (s,id) => sum(s.stocks.filter(x=>x.sourceStockId===id).map(x=>x.qty))+
  sum(s.events.flatMap(e=>e.lines.filter(l=>l.sourceStockId===id).map(l=>l.qty)));
export const remaining = (s,st) => receivedQuantity(st)-sum(s.sales.filter(x=>!x.void&&x.stockId===st.id).map(x=>x.qty))-bundleUsed(s,st.id)-movedOut(s,st.id);
export function moveStock(s,source,qty,marketId=null,price=source.price){
  requireInt(qty,'振替数量',true);requireInt(price,'販売価格');
  if(qty>remaining(s,source))throw Error('販売待ち数量を超えています');
  const market=s.markets.find(m=>m.id===marketId);
  if(marketId&&(!market||market.roundId!==source.roundId))throw Error('同じ納品回の販売イベントを選んでください');
  const child={id:crypto.randomUUID(),name:source.name,productId:source.productId,category:source.category,qty,price,cost:source.cost,date:source.date,test:source.test,roundId:source.roundId,channel:marketId?'external':'onsite',marketId,sourceStockId:source.id,depth:(source.depth||0)+1,eventId:null,eventLineId:null,note:'販売待ち商品から振替（追加仕入なし）'};
  s.stocks.push(child);return child;
}
// A personal order keeps its supplier quantity. Only its claimable delivery
// is reduced, while the destination receives a linked, non-purchased lot.
function settledOrderClaim(s,roundId,buyerId){
  const claimId=`round:${roundId}:${buyerId}`;
  return s.billingReviews?.some(x=>x.roundId===roundId&&x.buyerId===buyerId) ||
    s.collectionEntries?.some(x=>x.buyerId===buyerId&&(x.roundId===roundId||x.itemId===claimId)) ||
    s.collectionAllocations?.some(x=>x.buyerId===buyerId&&x.parts?.some(p=>p.itemId===claimId)) ||
    s.collectionCredits?.some(x=>x.buyerId===buyerId&&x.appliedTo===claimId) ||
    s.collectionReconciliations?.some(x=>x.buyerId===buyerId&&x.roundId===roundId);
}
export function transferOrderToSales(s,{sourceRoundId,destinationRoundId,buyerId,productId,qty,reason,confirmedCost=null}){
  requireInt(qty,'振替数量',true);
  const source=s.rounds.find(r=>r.id===sourceRoundId),destination=s.rounds.find(r=>r.id===destinationRoundId);
  const order=source?.orders[buyerId],product=source?.products.find(p=>p.id===productId);
  if(!source||!destination||!order||!product||source.test!==destination.test||destination.date<source.date||
    !['納品済み','精算済み'].includes(source.status)||!source.shortageConfirmation)
    throw Error('元の入荷済み注文と振替先の注文回を確認してください');
  if(product.price==null||order.cutQuantities?.[productId])throw Error('販売価格またはカット指定を先に確認してください');
  if(!String(reason||'').trim())throw Error('振替理由を入力してください');
  if(confirmedCost!=null){
    requireInt(confirmedCost,'確認した仕入単価');
    if(product.cost!=null&&product.cost!==confirmedCost)throw Error('元の注文回の仕入単価と一致しません');
  }
  const available=(order.deliveredQuantities?.[productId]??order.quantities[productId]??0)-(order.transferredQuantities?.[productId]||0);
  if(qty>available)throw Error('元の個人注文の未振替数を超えています');
  if(settledOrderClaim(s,source.id,buyerId))
    throw Error('元の請求・現金記録を確認してから振り替えてください');
  if(s.sales.some(x=>!x.void&&s.stocks.some(st=>st.id===x.stockId&&st.roundId===destination.id&&st.productId===productId)))
    throw Error('振替先に同じ商品の販売記録があります。既存販売との重複を照合してください');
  if(product.cost==null&&confirmedCost!=null)product.cost=confirmedCost;
  const id=crypto.randomUUID(),stockId=crypto.randomUUID();
  const transfer={id,sourceRoundId,destinationRoundId,buyerId,productId,qty,cost:product.cost??null,
    costSource:confirmedCost!=null?'本人が仕入単価を確認':'元の注文回の商品原価',
    stockId,reason:String(reason).trim(),at:new Date().toISOString()};
  s.orderTransfers??=[];s.orderTransfers.push(transfer);
  order.transferredQuantities??={};order.transferredQuantities[productId]=(order.transferredQuantities[productId]||0)+qty;
  s.stocks.push({id:stockId,roundId:destination.id,date:destination.date,test:destination.test,
    productId,name:product.name,category:product.category,qty,price:product.price,cost:transfer.cost,
    channel:'onsite',marketId:null,eventId:null,eventLineId:null,sourceOrderTransferId:id,depth:0,
    note:'個人注文から販売用へ振替（追加仕入なし）'});
  return transfer;
}
export function correctOrderToSalesTransfer(s,id,qty,reason){
  requireInt(qty,'訂正後の振替数量');
  const record=(s.orderTransfers||[]).find(x=>x.id===id),stock=s.stocks.find(x=>x.id===record?.stockId);
  const order=s.rounds.find(r=>r.id===record?.sourceRoundId)?.orders[record?.buyerId];
  if(!record||!stock||!order||!String(reason||'').trim())throw Error('振替記録と訂正理由を確認してください');
  if(qty===record.qty)throw Error('振替数量に変更がありません');
  if(qty<stock.qty-remaining(s,stock))throw Error('販売・再振替済みの数量は取り消せません');
  const base=order.deliveredQuantities?.[record.productId]??order.quantities[record.productId]??0;
  if(qty>base-(order.transferredQuantities[record.productId]-record.qty))throw Error('元の個人注文の未振替数を超えています');
  if(settledOrderClaim(s,record.sourceRoundId,record.buyerId))
    throw Error('請求・現金記録を確認してから振替を訂正してください');
  record.history??=[];record.history.push({at:new Date().toISOString(),previous:record.qty,updated:qty,reason:String(reason).trim()});
  order.transferredQuantities[record.productId]+=qty-record.qty;record.qty=qty;
  stock.qty=qty;stock.cancelled=qty===0;
  return record;
}
export const possibleSets=(s,b)=>b.components.length?Math.max(0,Math.min(...b.components.map(c=>{const st=s.stocks.find(x=>x.id===c.stockId);return st?Math.floor(remaining(s,st)/c.qty):0;}))):0;
export function sellBundle(s,b,qty,date,entry={}){
  requireInt(qty,'販売セット数',true);requireInt(b.price,'セット価格');
  if(qty>possibleSets(s,b))throw Error('構成商品の残数が足りません');
  const components=b.components.map(c=>({...c,cost:s.stocks.find(st=>st.id===c.stockId).cost}));
  const destinationType=entry.destinationType||'external',paymentStatus=entry.paymentStatus||'paid';
  if(!['external','unknown','buyer'].includes(destinationType)||!['paid','unconfirmed','later'].includes(paymentStatus))throw Error('販売先・支払状態を確認してください');

  if(destinationType==='buyer'&&!s.buyers.some(x=>x.id===entry.buyerId))throw Error('購入者を選んでください');
  const destinationName=destinationType==='external'?String(entry.destinationName||'').trim()||'外部販売（名称未入力）':destinationType==='buyer'?s.buyers.find(x=>x.id===entry.buyerId).name:null;
  const sale={id:crypto.randomUUID(),bundleId:b.id,marketId:b.marketId||null,roundId:b.roundId||s.markets.find(m=>m.id===b.marketId)?.roundId,name:b.name,qty,price:b.price,date,note:entry.note||'',paid:paymentStatus==='paid',pending:destinationType==='unknown',destinationType,paymentStatus,destinationName,buyerId:destinationType==='buyer'?entry.buyerId:null,chargeRoundId:destinationType==='buyer'?(b.roundId||s.markets.find(m=>m.id===b.marketId)?.roundId):null,components};
  if(destinationType==='external'&&!s.externalDestinations.includes(destinationName))s.externalDestinations.push(destinationName);
  s.bundleSales.push(sale);return sale;
}
export const bundleCost = sale => sale.components.some(c=>c.cost==null)?null:sum(sale.components.map(c=>c.qty*c.cost))*sale.qty;
export function marketTotals(s,m){
  const sales=s.sales.filter(x=>!x.void&&(x.marketId===m.id||(!x.marketId&&s.stocks.find(st=>st.id===x.stockId)?.marketId===m.id)));
  const sets=s.bundleSales.filter(x=>!x.void&&x.marketId===m.id);
  const revenue=sum(sales.map(x=>x.price*x.qty))+sum(sets.map(x=>x.price*x.qty));
  const costs=[...sales.map(x=>x.cost==null?null:x.cost*x.qty),...sets.map(bundleCost)];
  const cost=costs.some(x=>x==null)?null:sum(costs);
  const expense=m.expenseMode==='apply'&&m.expense!=null?m.expense:0;
  return {revenue,cost,baseProfit:cost==null?null:revenue-cost,profit:cost==null?null:revenue-cost-expense,expenseUnknown:m.expense==null,expenseApplied:m.expenseMode==='apply'&&m.expense!=null};
}
export function marketUsage(s,id){
  const stockIds=new Set(s.stocks.filter(st=>st.marketId===id).map(st=>st.id));
  return {
    stock:s.stocks.some(st=>st.marketId===id),
    sales:s.sales.some(x=>x.marketId===id||stockIds.has(x.stockId)),
    sets:s.bundles.some(x=>x.marketId===id)||s.bundleSales.some(x=>x.marketId===id),
    expense:!!s.markets.find(m=>m.id===id)?.expense,
    history:['history','adjustments','collectionEntries','receivableItems'].some(key=>(s[key]||[]).some(x=>x.marketId===id)),
  };
}
export function removeUnusedMarket(s,id){
  const usage=marketUsage(s,id);
  if(Object.values(usage).some(Boolean))throw Error('販売・セット・経費・履歴の記録があるため削除できません。候補から非表示にできます');
  s.markets=s.markets.filter(m=>m.id!==id);
}
export function deliveryTotals(s,r){
  const map=new Map();
  const add=(id,name,kind,qty)=>{const group=procurementGroup(r,id);if(group){id=group.primaryId;name=group.name;}if(!map.has(id))map.set(id,{id,name,personal:0,sales:0,snack:0,onsite:0,event:0,external:0});map.get(id)[kind]+=qty;};
  for(const p of r.products)for(const o of Object.values(r.orders))add(p.id,p.name,'personal',o.quantities[p.id]||0);
  for(const st of s.stocks.filter(st=>st.roundId===r.id&&!st.sourceStockId&&!st.sourceOrderTransferId&&!st.eventId)){
    add(st.productId||st.id,st.name,'sales',st.qty);
    add(st.productId||st.id,st.name,st.channel==='external'?'external':'onsite',st.qty);
  }
  for(const e of s.events.filter(e=>e.roundId===r.id))for(const l of e.lines){add(l.productId||l.id,l.name,'snack',l.qty);add(l.productId||l.id,l.name,'event',l.qty);}
  return [...map.values()].map(x=>({...x,qty:x.personal+x.sales+x.snack})).filter(x=>x.qty>0);
}
export function salesOrderQuantities(s, roundId) {
  const quantities = {};
  for (const stock of s.stocks.filter(
    (item) =>
      item.roundId === roundId && !item.sourceStockId && !item.sourceOrderTransferId && !item.eventId,
  )) {
    if (stock.productId)
      quantities[stock.productId] =
        (quantities[stock.productId] || 0) + stock.qty;
  }
  return quantities;
}
export function salesCutQuantities(s, roundId) {
  const quantities = {};
  for (const stock of s.stocks.filter(item => item.roundId === roundId && item.cut && !item.sourceStockId && !item.sourceOrderTransferId && !item.eventId))
    quantities[stock.productId] = (quantities[stock.productId] || 0) + stock.qty;
  return quantities;
}
export function setSalesOrderQuantities(s, roundId, quantities, cutQuantities = null) {
  const round = s.rounds.find((item) => item.id === roundId);
  if (!round) throw Error("納品回が見つかりません");
  const cuts = cutQuantities ?? salesCutQuantities(s, roundId);
  for (const product of round.products) {
    const target = Number(quantities[product.id] || 0);
    requireInt(target, `${product.name}の数量`);
    const cutTarget = Number(cuts[product.id] || 0);
    requireInt(cutTarget, `${product.name}のカット数量`);
    if (cutTarget > target || (cutTarget && (product.cutFee == null || !(product.cutSupported ?? product.name.includes('食パン')))))
      throw Error(`${product.name}のカット数量・加算額を確認してください`);
    for (const cut of [false, true]) {
    const variantTarget = cut ? cutTarget : target - cutTarget;
    const stocks = s.stocks.filter(
      (item) =>
        item.roundId === roundId &&
        !item.sourceStockId && !item.sourceOrderTransferId &&
        !item.eventId &&
        item.productId === product.id && !!item.cut === cut,
    );
    const current = sum(stocks.map((item) => item.qty));
    if (round.shortages?.length && variantTarget !== current) throw Error('欠品配分後は元の発注数を変更できません');
    const committed = sum(stocks.map((item) => item.qty - remaining(s, item)));
    if (variantTarget < committed)
      throw Error(
        `${product.name}は${committed}個を販売・セット使用済みです。先に販売記録を取り消してください`,
      );
    let difference = variantTarget - current;
    if (difference > 0) {
      if (stocks.length) stocks[0].qty += difference;
      else {
        s.stocks.push({
          id: crypto.randomUUID(),
          productId: product.id,
          name: cut ? `${product.name}（カット）` : product.name,
          category: product.category,
          qty: difference,
          price: product.price + (cut ? product.cutFee : 0),
          cost: product.cost ?? null,
          ...(cut ? { cut: true, cutFee: product.cutFee } : {}),
          date: round.date,
          test: round.test,
          note: "",
          eventId: null,
          eventLineId: null,
          roundId,
          marketId: null,
          channel: "sales",
          depth: 0,
        });
      }
    } else if (difference < 0) {
      let remove = -difference;
      for (const stock of [...stocks].reverse()) {
        const reducible = remaining(s, stock);
        const amount = Math.min(remove, reducible);
        stock.qty -= amount;
        remove -= amount;
        if (!remove) break;
      }
      if (remove) throw Error(`${product.name}の販売済み数量を確認してください`);
    }
    }
  }
  syncDeliveryLinks(s);
}
export function snackOrderEvent(s, roundId) {
  const events = s.events.filter((event) => event.roundId === roundId);
  return (
    events.find((event) => event.entryMode === "round") ||
    (events.length === 1 ? events[0] : null)
  );
}
export function snackOrderQuantities(s, roundId) {
  const event = snackOrderEvent(s, roundId);
  if (!event) return {};
  const quantities = {};
  for (const line of event.lines) {
    if (line.productId && !line.sourceStockId)
      quantities[line.productId] =
        (quantities[line.productId] || 0) + line.qty;
  }
  return quantities;
}
export function setSnackOrderQuantities(s, roundId, quantities) {
  const round = s.rounds.find((item) => item.id === roundId);
  if (!round) throw Error("納品回が見つかりません");
  let event = snackOrderEvent(s, roundId);
  const hasQuantity = round.products.some(
    (product) => Number(quantities[product.id] || 0) > 0,
  );
  if (!event && !hasQuantity) return;
  if (!event) {
    event = {
      id: crypto.randomUUID(),
      name: "おやつ用",
      date: round.date,
      test: round.test,
      roundId,
      entryMode: "round",
      note: "",
      lines: [],
    };
    s.events.push(event);
  }
  event.entryMode ??= "round";
  for (const product of round.products) {
    const target = Number(quantities[product.id] || 0);
    requireInt(target, `${product.name}の数量`);
    const lines = event.lines.filter((line) => line.productId === product.id && !line.sourceStockId);
    const current = sum(lines.map((line) => line.qty));
    if (round.shortages?.length && target !== current) throw Error('欠品配分後は元の発注数を変更できません');
    const committed = sum(
      lines.map(
        (line) =>
          (event.snackDraft||event.billing?snackPurposeQuantity(event,line.id):line.used) +
          sum(s.stocks.filter((stock) => stock.eventLineId === line.id).map((stock) => stock.qty)),
      ),
    );
    if (target < committed)
      throw Error(
        `${product.name}はおやつ使用・販売振替済みのため${committed}個未満にできません`,
      );
    let difference = target - current;
    if (difference > 0) {
      if (lines.length) lines[0].qty += difference;
      else {
        event.lines.push({
          id: crypto.randomUUID(),
          productId: product.id,
          name: product.name,
          category: product.category,
          cost: product.cost ?? null,
          qty: difference,
          used: 0,
        });
      }
    } else if (difference < 0) {
      let remove = -difference;
      for (const line of [...lines].reverse()) {
        const moved = sum(
          s.stocks
            .filter((stock) => stock.eventLineId === line.id)
            .map((stock) => stock.qty),
        );
        const reducible = line.qty - (event.snackDraft||event.billing?snackPurposeQuantity(event,line.id):line.used) - moved;
        const amount = Math.min(remove, reducible);
        line.qty -= amount;
        remove -= amount;
        if (!remove) break;
      }
      if (remove) throw Error(`${product.name}の使用数・振替数を確認してください`);
    }
  }
  syncDeliveryLinks(s);
}
export function validateCommerce(s){
  if(s.schema!==2)return;
  if(s.orderTransfers!=null){
    if(!Array.isArray(s.orderTransfers)||new Set(s.orderTransfers.map(x=>x.id)).size!==s.orderTransfers.length)
      throw Error('個人注文からの振替記録が重複しています');
    for(const x of s.orderTransfers){
      const from=s.rounds.find(r=>r.id===x.sourceRoundId),to=s.rounds.find(r=>r.id===x.destinationRoundId);
      const order=from?.orders[x.buyerId],product=from?.products.find(p=>p.id===x.productId);
      const stock=s.stocks.find(st=>st.id===x.stockId);
      if(!from||!to||!order||!product||!stock||from.test!==to.test||to.date<from.date||
        !Number.isSafeInteger(x.qty)||x.qty<0||!String(x.reason||'').trim()||
        stock.sourceOrderTransferId!==x.id||stock.roundId!==to.id||stock.productId!==x.productId||
        stock.qty!==x.qty||stock.cost!==x.cost||to.stockIds.includes(stock.id))
        throw Error('個人注文から販売用への振替元・振替先・原価を確認してください');
    }
    for(const r of s.rounds)for(const [buyerId,order] of Object.entries(r.orders))
      for(const [productId,qty] of Object.entries(order.transferredQuantities||{}))
        if(qty!==sum(s.orderTransfers.filter(x=>x.sourceRoundId===r.id&&x.buyerId===buyerId&&x.productId===productId).map(x=>x.qty)))
          throw Error('元の個人注文と販売用振替数量が一致しません');
  }
  const keys=new Set();for(const r of s.rounds){const k=r.date+':'+r.test;if(keys.has(k))throw Error('同じ納品日は既存の注文回を開いてください');keys.add(k);}
  for(const col of ['markets','bundles','bundleSales'])if(!Array.isArray(s[col])||new Set(s[col].map(x=>x.id)).size!==s[col].length)throw Error('販売データが重複しています');
  for(const e of s.events){const r=s.rounds.find(r=>r.id===e.roundId);if(!r||r.test!==e.test||!r.eventIds.includes(e.id))throw Error('行事の納品回を確認してください');}
  for(const e of s.events)for(const line of e.lines.filter(l=>l.sourceStockId)){
    const source=s.stocks.find(st=>st.id===line.sourceStockId);
    if(!source||source.eventId||source.roundId!==e.roundId||source.test!==e.test||source.cost!==line.cost||
      line.qty<1||e.date<source.date)throw Error('販売用からおやつへの振替元・原価・納品回を確認してください');
  }
  for(const st of s.stocks){
    const r=s.rounds.find(r=>r.id===st.roundId);if(!r||r.test!==st.test)throw Error('商品の納品回を確認してください');
    if(remaining(s,st)<0)throw Error('販売・セット・振替の数量が在庫を超えています');
    if(st.sourceStockId){const p=s.stocks.find(p=>p.id===st.sourceStockId);if(!p||st.depth!==(p.depth||0)+1||p.cost!==st.cost||p.roundId!==st.roundId||st.eventId||st.eventLineId||st.date<p.date)throw Error('振替元・原価が一致しません');}
    if(st.sourceOrderTransferId&&!s.orderTransfers?.some(x=>x.id===st.sourceOrderTransferId&&x.stockId===st.id))throw Error('個人注文からの振替履歴を確認してください');
    if(st.channel==='external'){const m=s.markets.find(m=>m.id===st.marketId);if(!m||m.roundId!==st.roundId)throw Error('外部販売先を選んでください');}
  }
  for(const m of s.markets){const r=s.rounds.find(r=>r.id===m.roundId);if(!m.name.trim()||!r||!/^\d{4}-\d{2}-\d{2}$/.test(m.date)||m.date<r.date)throw Error('販売イベント名・納品回・日付を確認してください');if(m.expense!=null)requireInt(m.expense,'出店経費');if(!['reference','apply'].includes(m.expenseMode))throw Error('経費の扱いを確認してください');}
  for(const b of s.bundles){const market=s.markets.find(m=>m.id===b.marketId), round=s.rounds.find(r=>r.id===(b.roundId||market?.roundId));if(!b.name.trim()||!round||(b.marketId&&!market)||!b.components.length||new Set(b.components.map(c=>c.stockId)).size!==b.components.length)throw Error('セット名・構成商品を確認してください');requireInt(b.price,'セット価格');for(const c of b.components){requireInt(c.qty,'必要数',true);if(s.stocks.find(st=>st.id===c.stockId)?.roundId!==round.id)throw Error('同じ納品回の販売用商品を選んでください');}}
  for(const x of s.bundleSales){const b=s.bundles.find(b=>b.id===x.bundleId),m=s.markets.find(m=>m.id===x.marketId),r=s.rounds.find(r=>r.id===(x.roundId||m?.roundId));requireInt(x.qty,'セット数',true);requireInt(x.price,'セット価格');if(!b||!r||(x.marketId&&!m)||(b.marketId||null)!==(x.marketId||null)||x.date<(m?.date||r.date)||!x.components.length||new Set(x.components.map(c=>c.stockId)).size!==x.components.length)throw Error('セット販売の記録を確認してください');if(x.paid!==(x.paymentStatus==='paid')||x.pending!==(x.destinationType==='unknown'))throw Error('セット販売の支払状態を確認してください');if(x.destinationType==='external'&&(!String(x.destinationName||'').trim()||!['paid','unconfirmed'].includes(x.paymentStatus)))throw Error('外部販売先の名称を確認してください');if(x.destinationType==='buyer'&&(x.paymentStatus!=='later'||!s.buyers.some(b=>b.id===x.buyerId)||x.chargeRoundId!==r.id))throw Error('購入者を確認してください');if(x.destinationType==='unknown'&&x.paymentStatus!=='unconfirmed')throw Error('未確認販売の支払状態を確認してください');for(const c of x.components){requireInt(c.qty,'構成数量',true);const st=s.stocks.find(st=>st.id===c.stockId);if(!st||st.roundId!==r.id||c.cost!==st.cost)throw Error('セットの仕入原価が一致しません');}}
}
