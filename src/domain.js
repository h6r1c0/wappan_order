import {effectiveReportRows} from './report-series.js';
import {validateCollectionWorkflow} from './collection-validation.js';
import {validateCashSettlement} from './cash-settlement.js';
import { deliveredQuantity, receivedQuantity, validateFulfillment } from './shortages.js';
import { permanentProduct } from "./excel.js";
import { bundleUsed, movedOut, bundleCost, validateCommerce } from "./commerce.js";
import {snackBillingPreview,snackPurposeQuantity,activeFiscalAdjustments} from './snack-billing.js';
export const uid = () => crypto.randomUUID();
export const monthKey = (date) => String(date || "").slice(0, 7);
export const monthProductsImported = (state, date) => {
  const month = monthKey(date);
  return (state.productImports || []).includes(month) || (state.rounds || []).some(
    (round) =>
      round.productImportPending == null &&
      monthKey(round.date) === month &&
      round.products?.length > 0,
  );
};
export const productAvailable = (p, date, roundId = "") => p.active && !p.retiredDuplicate && (permanentProduct(p.name) || p.lifecycle === "permanent" || (p.lifecycle !== "once" || (p.importMonth ? p.importMonth === monthKey(date) : roundId && p.roundId === roundId)) && (!p.start || p.start <= date) && (!p.end || date <= p.end));
export const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(
    new Date(),
  );
export const fiscalYear = (date) =>
  Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 4 ? 1 : 0);
export const yen = (n) =>
  n == null ? "未確定" : `${n.toLocaleString("ja-JP")}円`;
export const sum = (xs) => xs.reduce((a, b) => a + b, 0);
export function integer(v, label = "数値", signed = false) {
  if (
    v === "" ||
    v == null ||
    !Number.isSafeInteger(Number(v)) ||
    (!signed && Number(v) < 0) ||
    Math.abs(Number(v)) > 100000000
  )
    throw Error(`${label}は${signed ? "" : "0以上の"}整数で入力してください`);
  return Number(v);
}
export const price = (p) =>
  p.mode === "manual"
    ? p.manual
    : p.gross == null
      ? null
      : Math.floor(p.gross / 10) * 10;
// Imported rows retain the printed order. Products absent from the FAX sheet follow them.
export const faxProducts = (products) => products.map((product, index) => ({product, index}))
  .sort((a, b) => (a.product.faxOrder ?? Infinity) - (b.product.faxOrder ?? Infinity) || a.index - b.index)
  .map(({product}) => product);
export const normalize = (name) =>
  name
    .normalize("NFKC")
    .replace(/[\s　]+/g, "")
    .toLowerCase();
export function initialState() {
  const products = [
    ["milk", "ミルクスティックパン", 280, null, "パン"],
    ["brown", "黒糖ブレッド", 430, null, "パン"],
    ["galette", "ガレット", null, null, "焼き菓子"],
    ["donut", "ツイストドーナツ 2個入り", null, null, "パン"],
    ["bread", "湯種食パン", null, null, "パン"],
    ["walnut", "くるみパン", null, 138, "パン"],
    ["bean", "こしあんぱん", null, null, "パン"],
    ["apple", "りんごデニッシュ", null, 151, "パン"],
  ].map(([id, name, manual, cost, category]) => ({
    id,
    name,
    manual,
    cost,
    category,
    mode: manual == null ? "auto" : "manual",
    gross: null,
    active: true,
    start: "",
    end: "",
  }));
  return {
    schema: 1,
    markets: [], bundles: [], bundleSales: [], otherSales: [], externalDestinations: [], aliases: {products:{},buyers:{}}, productImports: [],
    products,
    buyers: [
      {
        id: "hori",
        name: "ホリ",
        active: true,
        fixed: [
          { productId: "galette", qty: 2 },
          { productId: "donut", qty: 2 },
        ],
      },
      {
        id: "asano",
        name: "浅野",
        active: true,
        fixed: [
          { productId: "brown", qty: 1 },
          { productId: "bread", qty: 1 },
        ],
      },
    ],
    rounds: [],
    stocks: [],
    sales: [],
    events: [],
    history: [],
    adjustments: [],
    collectionEntries: [], receivableItems: [], collectionReconciliations: [],
    externalCashReceipts: [], externalCashCorrections: [], supplierLegacyPaid: [], supplierPlans: [], supplierPayments: [], supplierPaymentCorrections: [],
    supplierTemplates: [], supplierDispatches: [],
    goals: { 2026: 50000 },
  };
}
export function snapshot(p, {snackOnly=false}={}) {
  const amount = price(p);
  if (amount == null && !snackOnly) throw Error(`${p.name}の販売価格を設定してください`);
  return { id: p.id, name: p.name, category: p.category, section:p.section || '', price: amount, priceSource:p.priceSource || (amount == null ? 'undecided' : p.mode === 'manual' ? 'manual':'sheet'), cost: p.cost ?? null,
    ...(p.lastEstimated ? {referenceEstimate:p.lastEstimated} : {}),
    ...(p.sourceName?{sourceName:p.sourceName}:{}),...(p.verifiedImportNames?.length?{verifiedImportNames:[...p.verifiedImportNames]}:{}),
    cutFee: p.cutFee ?? null,
    cutSupported: p.cutSupported ?? p.name.includes('食パン'),
    ...(p.faxOrder != null ? {faxOrder:p.faxOrder} : {}) };
}
export function newRound(state, date, test = false, includeFixed = false) {
  if (!date) throw Error("納品日を入力してください");
  if(state.rounds.some(r=>r.date===date&&r.test===test))throw Error("同じ納品日の注文回があります。既存の納品回を開いてください");
  const products = faxProducts(state.products)
    .filter((p) => productAvailable(p, date) && (price(p) != null || p.lifecycle === 'permanent' || state.buyers.some(b => b.fixed.some(f => f.productId === p.id))))
    .map(p => snapshot(p,{snackOnly:true}));
  const orders = {};
  for (const buyer of includeFixed ? state.buyers : []) {
    const fixed = buyer.fixed.filter(f => f.qty > 0 && products.some(p => p.id === f.productId));
    if (!fixed.length) continue;
    orders[buyer.id] = {name:buyer.name, quantities:Object.fromEntries(fixed.map(f => [f.productId,f.qty]))};
  }
  return {
    id: uid(),
    date,
    test,
    status: "入力中",
    note: "",
    products,
    orders,
    planned: null,
    invoice: null,
    eventIds: [],
    stockIds: [],
    productImportPending: !monthProductsImported(state, date),
  };
}
export const orderAmount = (round, order) =>
  sum(round.products.map((p) => (p.price ?? 0) * deliveredQuantity(order,p.id) +
    (p.cutFee || 0) * Math.min(order?.cutQuantities?.[p.id] || 0, deliveredQuantity(order,p.id))));
export const unpricedOrderLines = (round, order) => round.products.filter(p =>
  p.price == null && deliveredQuantity(order,p.id) > 0).map(p => ({
    productId:p.id, name:p.name, qty:deliveredQuantity(order,p.id),
  }));
export const roundRevenue = (r) =>
  sum(Object.values(r.orders).map((o) => orderAmount(r, o)));
export const productTotals = (r, orders = r.orders) =>
  r.products
    .map((p) => ({
      ...p,
      qty: sum(Object.values(orders).map((o) => o.quantities[p.id] || 0)),
    }))
    .filter((p) => p.qty > 0);
export function orderDraft(state, round, buyer) {
  if (round.orders[buyer.id]) return structuredClone(round.orders[buyer.id]);
  return {
    name: buyer.name,
    quantities: Object.fromEntries(
      buyer.fixed
        .filter((f) => round.products.some((p) => p.id === f.productId))
        .map((f) => [f.productId, f.qty]),
    ),
  };
}
export const soldQty = (s, id) =>
  sum(s.sales.filter((x) => !x.void && x.stockId === id).map((x) => x.qty)) + bundleUsed(s,id);
export const stockRemaining = (s, stock) => receivedQuantity(stock) - soldQty(s, stock.id) - movedOut(s,stock.id);
// A recorded sale may still have an unknown destination; it is no longer stock on hand.
export function stockAllocation(s, stock) {
  const unconfirmed = sum(s.sales.filter(x => !x.void && x.stockId === stock.id &&
    (x.pending || x.destinationType === 'unknown')).map(x => x.qty));
  const assigned = soldQty(s, stock.id) - unconfirmed;
  const remaining = stockRemaining(s, stock);
  const moved = movedOut(s, stock.id);
  return { ordered: stock.qty, received:receivedQuantity(stock), assigned, unconfirmed, remaining, moved };
}
export const transferredQty = (s, lineId) =>
  sum(s.stocks.filter((x) => x.eventLineId === lineId).map((x) => x.qty));
export const eventCost = (e) =>
  e.lines.some((l) => !l.sourceStockId && receivedQuantity(l) > 0 && l.cost == null)
    ? null
    : sum(e.lines.filter(l=>!l.sourceStockId).map((l) => receivedQuantity(l) * (l.cost || 0)));
// Physical use is not a fiscal claim. Only a saved, confirmed fiscal allocation
// can establish the amount; a draft can be previewed separately in the UI.
export const eventClaim = (e) => {
  if (!e.billing) return null;
  let amount=0;
  for (const item of e.billing.fiscal||[]) {
    const line=e.lines.find(l=>l.id===item.lineId);
    if (!line || line.cost==null) return null;
    amount+=item.qty*line.cost;
  }
  return amount;
};
export function invoiceDeductions(s, r) {
  const events = r.eventIds.map((id) => s.events.find((e) => e.id === id));
  const moved=(s.orderTransfers||[]).filter(x=>x.sourceRoundId===r.id&&x.qty>0);
  if (events.some((e) => eventCost(e) == null)) return null;
  if (moved.some(x=>x.cost==null))return null;
  if (r.stockIds.some(id => {const st=s.stocks.find(x=>x.id===id);return !st || receivedQuantity(st)>0 && st.cost==null;})) return null;
  return (
    sum(events.map(eventCost)) + sum(moved.map(x=>x.qty*x.cost)) +
    sum(
      r.stockIds.map((id) => {
        const st = s.stocks.find((x) => x.id === id);
        return receivedQuantity(st) * (st.cost || 0);
      }),
    )
  );
}
export function undoTransfer(s, stockId) {
  const stock = s.stocks.find((x) => x.id === stockId);
  if (!stock?.eventId || soldQty(s, stockId) > 0 || movedOut(s,stockId)>0)
    throw Error(
      "販売済みの商品は振替を戻せません。誤った販売は先に取消してください。",
    );
  stock.qty = 0;
  stock.cancelled = true;
}
// Correct the original transfer lot in place. Its ID and any valid sales stay
// attached; the released units become available on the original snack line.
export function snackTransferLimits(s,stockId){
  const stock=s.stocks.find(x=>x.id===stockId);
  const event=s.events.find(e=>e.id===stock?.eventId);
  const line=event?.lines.find(l=>l.id===stock?.eventLineId);
  if(!stock||!line||line.sourceStockId)throw Error('元のおやつ振替記録を確認してください');
  const sold=soldQty(s,stock.id),moved=movedOut(s,stock.id);
  const allocated=Math.max(event.snackDraft?snackPurposeQuantity(event,line.id,event.snackDraft):line.used,
    event.billing?snackPurposeQuantity(event,line.id,event.billing):0);
  const maximum=stock.qty+receivedQuantity(line)-allocated-transferredQty(s,line.id);
  return {sold,moved,minimum:sold+moved,maximum,unused:stock.qty-sold-moved};
}
export function correctSnackToSalesTransfer(s,stockId,quantity,reason){
  const stock=s.stocks.find(x=>x.id===stockId);
  const event=s.events.find(e=>e.id===stock?.eventId);
  const line=event?.lines.find(l=>l.id===stock?.eventLineId);
  if(!stock||!line||line.sourceStockId||!Number.isSafeInteger(quantity)||quantity<0||
    !String(reason||'').trim())throw Error('訂正する振替数量と理由を確認してください');
  if(quantity===stock.qty)throw Error('振替数量に変更がありません');
  const limits=snackTransferLimits(s,stockId);
  if(quantity<limits.minimum)throw Error(`販売済み・再振替済みの数量を下回っています（販売済み ${limits.sold}個・再振替済み ${limits.moved}個、最小 ${limits.minimum}個）。販売記録を先に確認してください`);
  if(quantity>limits.maximum)throw Error(`${line.name}：実入荷と用途割当を超えています`);
  stock.transferHistory??=[];
  stock.transferHistory.push({at:new Date().toISOString(),previous:stock.qty,updated:quantity,reason});
  stock.qty=quantity;
  stock.cancelled=quantity===0;
  return stock;
}
export function roundCost(s, r) {
  const deduction = invoiceDeductions(s, r);
  return r.invoice == null || deduction == null ? null : r.invoice - deduction;
}
// A complete invoice can establish the combined margin without allocating its
// cost to each sold product. Keep item costs unknown until they are confirmed.
export function roundAccounting(s, r) {
  const ids = new Set(r.stockIds);
  const stocks = r.stockIds.map(id => s.stocks.find(st => st.id === id));
  const transferredIds=new Set(s.stocks.filter(st=>st.roundId===r.id&&st.sourceOrderTransferId).map(st=>st.id));
  const sales = s.sales.filter(x => !x.void && (ids.has(x.stockId)||transferredIds.has(x.stockId)));
  const personal = roundRevenue(r);
  const onsite = sum(sales.map(x => x.qty * x.price));
  const revenue = personal + onsite;
  const unpriced = Object.values(r.orders).some(o => unpricedOrderLines(r, o).length);
  const itemized = roundCost(s, r);
  if (unpriced) return {personal, onsite, revenue:null, cost:null, profit:null, method:null};
  if (itemized != null && sales.every(x => x.cost != null)) {
    const cost = itemized + sum(sales.map(x => x.qty * x.cost));
    return {personal, onsite, revenue, cost, profit:revenue-cost, method:'itemized'};
  }
  // Only same-day sales can share the invoice in a dated report. Unsold units
  // stay in inventory and need their own cost; transfers and bundles use their
  // separate cost rules and cannot be inferred from this invoice alone.
  const events = r.eventIds.map(id => s.events.find(e => e.id === id));
  const eventCosts = events.map(e => e ? eventCost(e) : null);
  const remaining = stocks.map(st => st ? stockRemaining(s, st) : null);
  const bundles = (s.bundleSales||[]).some(x => !x.void && (x.roundId === r.id || x.parts?.some(p => ids.has(p.stockId))));
  const canPool = r.invoice != null && !(s.orderTransfers||[]).some(x=>x.sourceRoundId===r.id&&x.qty>0) &&
    !sales.some(x=>transferredIds.has(x.stockId)) && stocks.every(Boolean) &&
    eventCosts.every(x => x != null) && sales.every(x => x.date === r.date) &&
    remaining.every((qty,i) => qty != null && qty >= 0 && (qty === 0 || stocks[i].cost != null) && movedOut(s,stocks[i].id) === 0) && !bundles;
  if (!canPool) return {personal, onsite, revenue, cost:null, profit:null, method:null};
  const unsoldCost = sum(stocks.map((st,i) => remaining[i] * (st.cost || 0)));
  const cost = r.invoice - sum(eventCosts) - unsoldCost;
  if (cost < 0) return {personal, onsite, revenue, cost:null, profit:null, method:null};
  return {personal, onsite, revenue, cost, profit:revenue-cost, method:'invoice', unsoldCost};
}
export function roundSettlementStatus(s,r){
  if(!['納品済み','精算済み'].includes(r.status))return r.status;
  const pendingSnack=r.eventIds.some(id=>{const event=s.events.find(e=>e.id===id);return event?.snackDraft&&!event.billing;});
  const pendingSale=s.sales.some(x=>!x.void&&(r.stockIds.includes(x.stockId)||s.stocks.some(st=>st.id===x.stockId&&st.roundId===r.id&&st.sourceOrderTransferId))&&
    (x.destinationType==='unknown'||x.paymentStatus==='unconfirmed'));
  const complete=r.invoice!=null&&
    (r.shortageConfirmation==='none'||r.shortageConfirmation==='yes'&&r.shortageReviewComplete)&&
    roundAccounting(s,r).profit!=null&&!pendingSnack&&!pendingSale;
  return complete?'精算済み':'納品済み';
}
export function transfer(s, event, line, qty, sellingPrice, date) {
  integer(qty, "振替数");
  integer(sellingPrice, "販売価格");
  if (!qty) throw Error("振替数は1以上にしてください");
  if (line.cost == null) throw Error("仕入単価を確認して入力してください");
  const allocated=Math.max(event.snackDraft?snackPurposeQuantity(event,line.id,event.snackDraft):line.used,
    event.billing?snackPurposeQuantity(event,line.id,event.billing):0);
  if (qty > receivedQuantity(line) - allocated - transferredQty(s, line.id))
    throw Error("余剰数を超えています");
  s.stocks.push({
    id: uid(),
    name: line.name,
    productId: line.productId,
    category: line.category || "パン",
    qty,
    cost: line.cost,
    price: sellingPrice,
    date,
    test: event.test,
    eventId: event.id,
    eventLineId: line.id,
    note: `${event.name}の余剰`,
    roundId: null,
    channel: 'onsite', depth: 0,
  });
}
export function addSale(s, stock, entry) {
  integer(entry.qty, "販売数");
  if (entry.qty < 1 || entry.qty > stockRemaining(s, stock))
    throw Error("販売数が残数を超えています");
  const destinationType = entry.destinationType || (entry.pending ? "unknown" : entry.paid ? "external" : "buyer");
  const paymentStatus = entry.paymentStatus || (entry.pending ? "unconfirmed" : entry.paid ? "paid" : "later");
  if (destinationType === "buyer" && !entry.buyerId) throw Error("購入者を選んでください");
  if (destinationType === "buyer" && !s.rounds.some(r=>r.id===entry.chargeRoundId&&r.test===stock.test))
    throw Error('請求先の注文回が一致しません。割当を保存していません');
  if (destinationType === "external" && !String(entry.destinationName || "").trim()) entry.destinationName = "外部販売（名称未入力）";
  const salePrice = entry.price ?? stock.price;
  integer(salePrice, "販売価格");
  if (!['buyer','external','unknown'].includes(destinationType) || !['paid','later','unconfirmed'].includes(paymentStatus)) throw Error("販売先・支払状態を確認してください");
  if (destinationType === 'unknown' && paymentStatus !== 'unconfirmed') throw Error("販売先未確認は入金未確認として保存してください");
  if (destinationType === 'buyer' && paymentStatus !== 'later') throw Error("購入者への販売は後日請求として保存してください");
  const buyerName = destinationType === 'buyer'
    ? s.buyers.find((b) => b.id === entry.buyerId)?.name
    : destinationType === 'external'
      ? String(entry.destinationName).trim()
      : "販売先未確認";
  s.sales.push({
    ...entry,
    id: uid(),
    stockId: stock.id,
    destinationType,
    paymentStatus,
    destinationName: destinationType === 'external' ? String(entry.destinationName).trim() : null,
    pending: destinationType === 'unknown',
    paid: paymentStatus === 'paid',
    buyerId: destinationType === 'buyer' ? entry.buyerId : null,
    chargeRoundId: destinationType === 'buyer' ? entry.chargeRoundId : null,
    buyerName,
    price: salePrice,
    cost: stock.cost,
  });
  if (destinationType === 'external') {
    s.externalDestinations ??= [];
    if (buyerName !== '外部販売（名称未入力）' && !s.externalDestinations.includes(buyerName))
      s.externalDestinations.push(buyerName);
  }
}
export function updateSaleDestination(s, saleId, entry) {
  const sale = s.sales.find((item) => item.id === saleId);
  if (!sale || sale.void) throw Error("変更できる販売記録が見つかりません");
  const stock = s.stocks.find((item) => item.id === sale.stockId);
  if (!stock) throw Error("販売元の商品が見つかりません");
  const destinationType = entry.destinationType;
  if (!['buyer', 'external', 'unknown'].includes(destinationType))
    throw Error("販売先を確認してください");
  if (Object.hasOwn(entry,'salePlace')) sale.salePlace=entry.salePlace;
  if (Object.hasOwn(entry,'marketId')) sale.marketId=entry.marketId;
  if (destinationType === 'buyer') {
    const buyer = s.buyers.find((item) => item.id === entry.buyerId);
    if (!buyer) throw Error("購入者を選んでください");
    const chargeRoundId = entry.chargeRoundId || stock.roundId || null;
    if (chargeRoundId) {
      const round = s.rounds.find((item) => item.id === chargeRoundId);
      if (!round || round.test !== stock.test)
        throw Error("集金する注文回のテスト区分が一致しません");
    }
    if(!chargeRoundId)throw Error('請求先の注文回を選んでください');
    Object.assign(sale, {
      destinationType: 'buyer',
      paymentStatus: 'later',
      pending: false,
      paid: false,
      buyerId: buyer.id,
      buyerName: buyer.name,
      chargeRoundId,
      destinationName: null,
    });
    return sale;
  }
  if (destinationType === 'external') {
    const destinationName = String(entry.destinationName || '').trim() || '外部販売（名称未入力）';
    const paymentStatus = entry.paymentStatus === 'paid' ? 'paid' : 'unconfirmed';
    Object.assign(sale, {
      destinationType: 'external',
      paymentStatus,
      pending: false,
      paid: paymentStatus === 'paid',
      buyerId: null,
      buyerName: destinationName,
      chargeRoundId: null,
      destinationName,
    });
    s.externalDestinations ??= [];
    if (destinationName !== '外部販売（名称未入力）' && !s.externalDestinations.includes(destinationName))
      s.externalDestinations.push(destinationName);
    return sale;
  }
  Object.assign(sale, {
    destinationType: 'unknown',
    paymentStatus: 'unconfirmed',
    pending: true,
    paid: false,
    buyerId: null,
    buyerName: '販売先未確認',
    chargeRoundId: null,
    destinationName: null,
  });
  return sale;
}
export function assignSalesToBuyer(s, assignments, buyerId, chargeRoundId = null) {
  const rows = assignments.map((item) =>
    typeof item === "string" ? { saleId: item, qty: null } : item,
  );
  if (!rows.length) throw Error("割り当てる販売記録を選んでください");
  if (new Set(rows.map((row) => row.saleId)).size !== rows.length)
    throw Error("同じ販売記録が重複しています");
  for (const row of rows) {
    const sale = s.sales.find((item) => item.id === row.saleId);
    if (
      !sale ||
      sale.void ||
      (!sale.pending && sale.destinationType !== 'unknown')
    )
      throw Error("販売先未確認の記録だけを選んでください");
    const qty = row.qty == null ? sale.qty : integer(row.qty, "割り当て数量");
    if (qty < 1 || qty > sale.qty)
      throw Error("割り当て数量が販売先未確認の残数を超えています");
    let assignedId = sale.id;
    if (qty < sale.qty) {
      sale.qty -= qty;
      const assigned = { ...sale, id: uid(), qty };
      s.sales.push(assigned);
      assignedId = assigned.id;
    }
    updateSaleDestination(s, assignedId, {
      destinationType: 'buyer',
      buyerId,
      chargeRoundId,
    });
  }
}
export function assignUnknownSale(s, saleId, qty, destination) {
  const sale = s.sales.find((item) => item.id === saleId);
  if (!sale || sale.void || (!sale.pending && sale.destinationType !== 'unknown'))
    throw Error('販売先未確認の記録だけを選んでください');
  integer(qty, '割り当て数量');
  if (qty < 1 || qty > sale.qty) throw Error('未確認の残数を超えています');
  let target = sale;
  if (qty < sale.qty) {
    sale.qty -= qty;
    target = { ...sale, id: uid(), qty };
    s.sales.push(target);
  }
  return updateSaleDestination(s, target.id, destination);
}
export const isSaleTest = (s, sale) =>
  s.stocks.find((x) => x.id === sale.stockId)?.test;
export function collections(s, from, to, roundId = null, includeTest = false) {
  const map = new Map();
  const add = (id, name, kind, amount, description, category = 'その他', unpriced = false) => {
    if (!map.has(id))
      map.set(id, { id, name, normal: 0, onsite: 0, snack:0, lines: [], categories: { パン: 0, 焼き菓子: 0, おやつ:0, その他: 0 } });
    const row = map.get(id);
    row[kind] += amount;
    row.categories[category in row.categories ? category : 'その他'] += amount;
    row.lines.push({ description, amount, category, unpriced });
  };
  for (const r of s.rounds.filter(
    (r) =>
      (includeTest || !r.test) &&
      (roundId ? r.id === roundId : from <= r.date && r.date <= to),
  ))
    for (const [id, o] of Object.entries(r.orders)) {
      const amount = orderAmount(r, o);
      if (amount || unpricedOrderLines(r,o).length) for (const product of r.products) {
        const qty = deliveredQuantity(o,product.id);
        if (qty) add(id, s.buyers.find((b) => b.id === id)?.name || o.name,
          'normal', product.price == null ? 0 : product.price * qty + (product.cutFee || 0) * Math.min(o.cutQuantities?.[product.id] || 0, qty),
          `${r.date} ${product.name} ×${qty}${o.cutQuantities?.[product.id] ? `（カット ${Math.min(o.cutQuantities[product.id],qty)}個）` : ''}`, product.category, product.price == null);
      }
    }
  for (const sale of s.sales.filter(
    (x) =>
      !x.void &&
      (x.destinationType || (!x.paid && !x.pending ? 'buyer' : 'external')) === 'buyer' &&
      (includeTest || !isSaleTest(s, x)) &&
      (roundId ? x.chargeRoundId === roundId : from <= x.date && x.date <= to),
  ))
    add(
      sale.buyerId,
      s.buyers.find((b) => b.id === sale.buyerId)?.name || sale.buyerName,
      "onsite",
      sale.price * sale.qty,
      `${sale.date} ${s.stocks.find((st) => st.id === sale.stockId).name} ×${sale.qty}`,
      s.stocks.find((st) => st.id === sale.stockId)?.category,
    );
  for (const sale of (s.bundleSales||[]).filter(
    (x) => !x.void && x.destinationType === 'buyer' && (includeTest || !s.rounds.find(r=>r.id===x.chargeRoundId)?.test) &&
      (roundId ? x.chargeRoundId === roundId : from <= x.date && x.date <= to),
  )) add(sale.buyerId,s.buyers.find(b=>b.id===sale.buyerId)?.name||sale.destinationName,'onsite',sale.price*sale.qty,`${sale.date} ${sale.name} ×${sale.qty}`);
  for(const event of s.events.filter(e=>e.billing && (includeTest||!e.test) &&
    (roundId?e.roundId===roundId:from<=e.date&&e.date<=to)))
    for(const item of event.billing.household||[]){
      const buyer=s.buyers.find(b=>b.id===item.buyerId),line=event.lines.find(l=>l.id===item.lineId);
      const group=(event.billing.groups||[]).find(g=>g.id===item.groupId);
      add(item.buyerId,buyer?.name||'', 'snack',item.qty*item.unitPrice,
        `${event.date} ${event.billing.label}・${line?.name||group?.label||'共通単価'} ${item.unitPrice}円 ×${item.qty}`,'おやつ');
    }
  for(const item of (s.otherSales||[]).filter(x=>!x.void&&x.paymentStatus==='unpaid'&&
    (includeTest||!x.test)))for(const assignment of item.allocations||[]){
    if(roundId?assignment.chargeRoundId!==roundId:!(from<=item.date&&item.date<=to))continue;
    add(assignment.buyerId,s.buyers.find(b=>b.id===assignment.buyerId)?.name||'', 'onsite',
      assignment.qty*item.unitPrice,`${item.date} ${item.name} ×${assignment.qty}`,'その他');
  }
  return [...map.values()].map((r) => ({ ...r, total: r.normal + r.onsite + r.snack,
    unpriced: roundId ? unpricedOrderLines(s.rounds.find(x=>x.id===roundId),s.rounds.find(x=>x.id===roundId)?.orders[r.id] || {quantities:{}}) : [] }));
}
// Claims are distinct obligations. Additional claims are a labelled portion of the
// round invoice, not a second charge. Opening balances have no invented order.
export function effectiveCollectionState(s){
  const corrected=(key)=>(s[key]||[]).filter(x=>!(s.collectionCorrections||[]).some(c=>c.kind===key&&c.targetId===x.id));
  const canceledClaims=new Set((s.receivableCorrections||[]).map(x=>x.targetId));
  return {...s,collectionEntries:corrected('collectionEntries'),collectionReconciliations:corrected('collectionReconciliations'),
    receivableItems:(s.receivableItems||[]).filter(x=>!canceledClaims.has(x.id))};
}
export function collectionDueItems(s, roundId, buyerId) {
  s=effectiveCollectionState(s);
  const target=s.rounds.find(r=>r.id===roundId);
  if(!target) throw Error('注文回が見つかりません');
  const eligible=s.rounds.filter(r=>(r.test===target.test || r.collectionLive) && (r.date<target.date || r.date===target.date&&r.id<=target.id))
    .sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  // A test-labelled later round can still collect an earlier live round. Its
  // opening claim must accompany that live round's receipt; otherwise the
  // receipt's opening portion appears as credit against a later invoice.
  const openingEligible=x=>!target.test||target.collectionLive||eligible.some(r=>r.collectionLive&&x.date<=r.date);
  const items=(s.receivableItems||[]).filter(x=>x.buyerId===buyerId && x.kind==='opening' && x.date<=target.date && openingEligible(x))
    .map(x=>({...x,roundId:null,balance:x.amount}));
  for(const r of eligible){
    const total=collections(s,'','',r.id,r.test).find(x=>x.id===buyerId)?.total||0;
    const additions=(s.receivableItems||[]).filter(x=>x.kind==='additional'&&x.roundId===r.id&&x.buyerId===buyerId);
    const noted=sum(additions.map(x=>x.amount));
    if(total<noted) throw Error('追加請求が本来請求額を超えています');
    if(total-noted>0) items.push({id:`round:${r.id}:${buyerId}`,kind:'round',roundId:r.id,date:r.date,amount:total-noted,balance:total-noted,reason:'未払い / 未受取',note:`${r.date} 請求分`});
    for(const x of additions) items.push({...x,balance:x.amount});
  }
  items.sort((a,b)=>a.date.localeCompare(b.date)||
    ({opening:0,round:1,additional:2}[a.kind]-{opening:0,round:1,additional:2}[b.kind])||
    a.id.localeCompare(b.id));
  const reconcile=(s.collectionReconciliations||[]).filter(x=>x.buyerId===buyerId&&eligible.some(r=>r.id===x.roundId));
  for(const x of reconcile){
    const item=items.find(i=>i.id===`round:${x.roundId}:${buyerId}`);
    if(item) item.balance=Math.max(0,item.balance-x.amount);
  }
  const credits=(s.collectionCredits||[]).filter(x=>x.buyerId===buyerId&&eligible.some(r=>r.id===x.roundId)&&
    (x.date==null ? x.roundId===target.id||eligible.some(r=>r.id===x.roundId&&r.date<=target.date) : x.date<=target.date));
  let credit=sum(credits.filter(x=>!x.appliedTo).map(x=>x.amount));
  for(const x of credits.filter(x=>x.appliedTo)){
    const item=items.find(i=>i.id===x.appliedTo);
    if(item)item.balance=Math.max(0,item.balance-x.amount);
  }
  const eligibleIds=new Set(eligible.map(r=>r.id));
  const claimIds=new Set(items.map(i=>i.id));
  const entries=(s.collectionEntries||[]).filter(e=>e.buyerId===buyerId&&(
    eligibleIds.has(e.roundId)||e.received>0&&(
      claimIds.has(e.itemId)||
      (s.collectionAllocations||[]).some(a=>a.entryId===e.id&&a.parts.some(p=>claimIds.has(p.itemId)))
    )
  ));
  let unallocated=0;
  let conflicted=0;
  let held=0;
  const unallocatedEntryIds=[];
  const appliedByReceipt={},creditSources=[{entry:null,amount:credit}];
  const apply=(entry,item,amount)=>{
    const used=Math.min(Math.max(0,amount),item.balance);item.balance-=used;
    if(entry.received>0&&used){const parts=appliedByReceipt[entry.id]??=[];const cash=Math.min(used,Math.max(0,entry.received-parts.reduce((n,p)=>n+p.amount,0)));const part=parts.find(p=>p.itemId===item.id);if(part)part.amount+=cash;else if(cash)parts.push({itemId:item.id,amount:cash});}
    return used;
  };
  for(const entry of entries){
    let amount=entry.received+entry.adjustment;
    if(amount<0){
      let refund=-amount;const fromHeld=Math.min(held,refund);held-=fromHeld;refund-=fromHeld;
      const fromCredit=Math.min(credit,refund);credit-=fromCredit;refund-=fromCredit;let removeCredit=fromCredit;for(const source of [...creditSources].reverse()){const used=Math.min(source.amount,removeCredit);source.amount-=used;removeCredit-=used;if(!removeCredit)break;}
      for(const item of [...items].reverse()){const reopen=Math.min(refund,item.amount-item.balance);item.balance+=reopen;refund-=reopen;if(!refund)break;}
      if(refund)items.push({id:`refund:${entry.id}`,kind:'refund',roundId:entry.roundId,date:entry.date,amount:refund,balance:refund,reason:'返金',note:'受取訂正後に確認が必要な返金分'});
      continue;
    }
    const application=(s.collectionAllocations||[]).find(x=>x.entryId===entry.id);
    if(application){
      // An old "already paid" confirmation may predate an actual receipt
      // allocated to the very same invoice. Neither record authorizes moving
      // that cash to another claim; surface the overlap for correction.
      if(reconcile.some(x=>x.roundId===entry.roundId&&application.parts.some(p=>p.itemId===`round:${x.roundId}:${buyerId}`))){
        unallocated+=entry.received;
        conflicted+=entry.received;
        unallocatedEntryIds.push(entry.id);
        continue;
      }
      for(const part of application.parts){
        const chosen=items.find(x=>x.id===part.itemId);
        if(chosen) apply(entry,chosen,part.amount);
      }
      if(eligibleIds.has(entry.roundId)){
        const applied=(appliedByReceipt[entry.id]||[]).reduce((n,p)=>n+p.amount,0);
        held+=Math.max(0,entry.received-applied);
      }
      continue;
    }
    // A historical paid reconciliation and a later cash receipt for the same
    // invoice are distinct records. Without an explicit destination, applying
    // that cash to an earlier opening claim would silently mark it paid.
    if(entry.received>0&&!entry.itemId&&reconcile.some(x=>x.roundId===entry.roundId)){
      unallocated+=entry.received;
      conflicted+=entry.received;
      unallocatedEntryIds.push(entry.id);
      continue;
    }
    // A later screen can collect a specifically chosen older claim. When
    // revisiting that claim, apply only its explicit destination, never the
    // remainder to a different invoice or an inferred credit.
    if(!eligibleIds.has(entry.roundId)){
      const chosen=items.find(x=>x.id===entry.itemId);
      if(chosen)apply(entry,chosen,amount);
      continue;
    }
    // An overpayment explicitly kept for a future decision is not permission
    // to settle a different, older invoice. Apply only a uniquely identifiable
    // claim in the receipt's own round; keep the rest available for refund or
    // a later, explicit allocation.
    if(entry.reason==='多く受け取ったので次回へ預かる'&&!entry.itemId){
      const own=items.filter(x=>x.roundId===entry.roundId&&x.balance>0);
      if(own.length===1){const used=apply(entry,own[0],amount);amount-=used;}
      held+=amount;
      continue;
    }
    // An older receipt cannot become ambiguous merely because a later round
    // added a new claim. Evaluate the claims that existed in its own round.
    const origin=eligible.find(r=>r.id===entry.roundId);
    const open=items.filter(x=>x.balance>0&&(x.kind==='opening'&&origin&&x.date<=origin.date||
      eligible.some(r=>r.id===x.roundId&&origin&&(r.date<origin.date||r.date===origin.date&&r.id<=origin.id))));
    const outstanding=sum(open.map(x=>x.balance));
    if(!entry.itemId&&entry.received>0&&open.length>1&&amount<outstanding){
      unallocated+=amount;
      unallocatedEntryIds.push(entry.id);
      continue;
    }
    if(entry.itemId){
      const chosen=items.find(x=>x.id===entry.itemId);
      if(chosen){const used=apply(entry,chosen,amount);amount-=used;}
      // A later correction may lower that invoice. Its unused cash stays with
      // the receipt until the person chooses a refund or a future claim.
      held+=amount;
      continue;
    }
    for(const item of open){
      const used=apply(entry,item,amount);amount-=used;
      if(!amount) break;
    }
    credit+=amount;creditSources.push({entry,amount});
  }
  if(credit)for(const source of creditSources){for(const item of items){const used=Math.min(source.amount,item.balance);if(source.entry)apply(source.entry,item,used);else item.balance-=used;source.amount-=used;credit-=used;if(!source.amount)break;}}
  return {items,credit:credit+held,held,unallocated,conflicted,unallocatedEntryIds,appliedByReceipt};
}
export function collectionPosition(s, roundId, buyerId) {
  s=effectiveCollectionState(s);
  const round = s.rounds.find((r) => r.id === roundId);
  if (!round) throw Error('注文回が見つかりません');
  const earlier = s.rounds.filter((r) => (r.test === round.test || r.collectionLive) &&
    (r.date < round.date || (r.date === round.date && r.id < round.id)));
  const billedBefore = sum(earlier.map((r) =>
    collections(s, '', '', r.id, r.test).find((row) => row.id === buyerId)?.total || 0));
  const receivedBefore = sum((s.collectionEntries || [])
    .filter((entry) => earlier.some((r) => r.id === entry.roundId) && entry.buyerId === buyerId)
    .map((entry) => entry.received + (entry.adjustment || 0)));
  const current = collections(s, '', '', roundId, round.test)
    .find((row) => row.id === buyerId)?.total || 0;
  const entries = (s.collectionEntries || []).filter((entry) =>
    entry.roundId === roundId && entry.buyerId === buyerId);
  const received = sum(entries.map((entry) => entry.received));
  const adjusted = sum(entries.map((entry) => entry.adjustment || 0));
  const opening=sum((s.receivableItems||[]).filter(x=>x.kind==='opening'&&x.buyerId===buyerId&&x.date<=round.date&&(!round.test||round.collectionLive||earlier.some(r=>r.collectionLive&&x.date<=r.date))).map(x=>x.amount));
  const reconciled=sum((s.collectionReconciliations||[]).filter(x=>x.buyerId===buyerId&&earlier.some(r=>r.id===x.roundId)).map(x=>x.amount));
  const credits=sum((s.collectionCredits||[]).filter(x=>x.buyerId===buyerId&&(x.roundId===roundId||earlier.some(r=>r.id===x.roundId))&&(x.date==null||x.date<=round.date)).map(x=>x.amount));
  const carry = billedBefore + opening - receivedBefore - reconciled - credits;
  const confirmedHistorical=sum((s.collectionReconciliations||[]).filter(x=>x.buyerId===buyerId&&x.roundId===roundId).map(x=>x.amount));
  const dueState=collectionDueItems(s,roundId,buyerId);
  const eligibleIds=new Set([...earlier.map(r=>r.id),roundId]);
  const targetedLater=(s.collectionEntries||[]).filter(e=>e.buyerId===buyerId&&e.received>0&&!eligibleIds.has(e.roundId)).flatMap(e=>{
    const parts=(s.collectionAllocations||[]).find(a=>a.entryId===e.id)?.parts||
      (e.itemId?[{itemId:e.itemId,amount:e.received}]:[]);
    return parts.filter(p=>dueState.items.some(i=>i.id===p.itemId)).map(p=>({...p,entry:e}));
  });
  const laterForPrior=sum(targetedLater.filter(p=>dueState.items.some(i=>i.id===p.itemId&&i.roundId!==roundId)).map(p=>p.amount));
  const laterForCurrent=sum(targetedLater.filter(p=>dueState.items.some(i=>i.id===p.itemId&&i.roundId===roundId)).map(p=>p.amount));
  const currentForPrior=sum(entries.filter(e=>e.received>0).flatMap(e=>{
    const parts=(s.collectionAllocations||[]).find(a=>a.entryId===e.id)?.parts||
      (e.itemId?[{itemId:e.itemId,amount:e.received}]:[]);
    return parts.filter(p=>dueState.items.some(i=>i.id===p.itemId&&i.roundId!==roundId)).map(p=>p.amount);
  }));
  // Older credits implicitly reduced the invoice. A refund reverses that use;
  // a newly targeted credit is already committed and cannot be refunded too.
  const legacyCredit=sum((s.collectionCredits||[]).filter(x=>x.buyerId===buyerId&&!x.appliedTo&&
    (x.roundId===roundId||earlier.some(r=>r.id===x.roundId))&&x.date<=round.date).map(x=>x.amount));
  const refunded=sum((s.collectionEntries||[]).filter(x=>x.buyerId===buyerId&&x.received<0&&
    (x.roundId===roundId||earlier.some(r=>r.id===x.roundId))).map(x=>-x.received));
  const refundableCredit=Math.max(dueState.credit,legacyCredit-refunded);
  const outstanding=sum(dueState.items.map(x=>x.balance));
  const rawBalance=carry+current-received-adjusted-confirmedHistorical-laterForPrior-laterForCurrent;
  const priorDue=dueState.items.filter(x=>x.roundId!==roundId).reduce((n,x)=>n+x.balance,0);
  const priorBalance=carry-laterForPrior-currentForPrior;
  return { carry:dueState.held||dueState.conflicted?priorDue:priorBalance, current, received:received+laterForCurrent-currentForPrior, adjusted, confirmedHistorical,
    balance:outstanding>0?rawBalance+dueState.held+dueState.conflicted:rawBalance,
    credits, availableCredit:refundableCredit, held:dueState.held, entries, unallocated:dueState.unallocated, due:dueState.items.filter(x=>x.balance>0) };
}
export function report(s, from, to, year, {includeTest=false} = {}) {
  const inRange = (d) => from <= d && d <= to;
  let rows = [];
  const pooledSales = new Set();
  for (const r of s.rounds.filter((r) => (includeTest||!r.test) && inRange(r.date) && (Object.keys(r.orders).length || r.invoice!=null))) {
    const combined = roundAccounting(s,r);
    const pooled = combined.method === 'invoice';
    if (pooled) for (const x of s.sales.filter(x => !x.void && r.stockIds.includes(x.stockId))) pooledSales.add(x.id);
    const revenue = pooled ? combined.revenue : roundRevenue(r),
      cost = pooled ? combined.cost : roundCost(s, r);
    rows.push({
      id: r.id,
      date: r.date,
      type: pooled ? "注文・販売用（合計）" : "通常販売",
      name: `${r.date} 納品`,
      revenue,
      cost,
      profit: cost == null ? null : revenue - cost,
      ...(pooled ? {personal:combined.personal,onsite:combined.onsite} : {}),
      provisional: roundSettlementStatus(s,r) !== "精算済み",
      test: !!r.test,
    });
  }
  for (const sale of s.sales.filter(
    (x) => !x.void && !pooledSales.has(x.id) && (includeTest||!isSaleTest(s, x)) && inRange(x.date),
  ))
    rows.push({
      id: sale.id,
      date: sale.date,
      type: "販売用商品",
      name: s.stocks.find((st) => st.id === sale.stockId).name,
      revenue: sale.qty * sale.price,
      cost: sale.cost == null ? null : sale.qty * sale.cost,
      profit: sale.cost == null ? null : sale.qty * (sale.price - sale.cost),
      provisional: (()=>{const st=s.stocks.find(st=>st.id===sale.stockId),mid=sale.marketId||st?.marketId;return mid && s.markets?.find(m=>m.id===mid)?.expense==null;})(),
      test:isSaleTest(s,sale),
    });
  for(const x of (s.bundleSales||[]).filter(x=>!x.void&&inRange(x.date))){
    const m=s.markets.find(m=>m.id===x.marketId),r=s.rounds.find(r=>r.id===(x.roundId||m?.roundId));if(r?.test&&!includeTest)continue;
    const cost=bundleCost(x),revenue=x.price*x.qty;
    rows.push({id:x.id,date:x.date,type:'外部セット販売',name:x.name,revenue,cost,profit:cost==null?null:revenue-cost,provisional:!!m&&m.expense==null,test:!!r?.test});
  }
  for(const m of (s.markets||[]).filter(m=>inRange(m.date)&&(includeTest||!s.rounds.find(r=>r.id===m.roundId)?.test))){
    if(m.expenseMode==='apply'&&m.expense!=null)rows.push({id:m.id,date:m.date,type:'外部販売経費',name:m.name,revenue:0,cost:0,profit:-m.expense,expense:m.expense,test:!!s.rounds.find(r=>r.id===m.roundId)?.test});
  }
  for(const event of s.events.filter(e=>e.billing&&(includeTest||!e.test)&&inRange(e.date))){
    const billing=snackBillingPreview(s,event);
    if(billing.household)rows.push({id:`snack:${event.id}`,date:event.date,type:'おやつ家庭請求',name:event.billing.label,
      revenue:billing.household,cost:billing.cost,profit:billing.profit,provisional:!billing.complete,test:!!event.test});
  }
  for(const item of (s.otherSales||[]).filter(x=>!x.void&&(includeTest||!x.test)&&inRange(x.date))){
    const revenue=item.qty*item.unitPrice,cost=item.qty*item.unitCost;
    rows.push({id:item.id,date:item.date,type:'その他の販売',name:item.name,revenue,cost,profit:revenue-cost,
      paymentStatus:item.paymentStatus,provisional:item.paymentStatus==='unpaid',test:!!item.test});
  }
  for (const h of s.history.filter((h) => (includeTest||!h.test) && inRange(h.date)))
    rows.push({
      ...h,
      type: "過去実績",
      name: h.note || "過去実績",
      profit: h.revenue == null ? h.profit : h.revenue - h.cost,
    });
  const selected=effectiveReportRows(rows);rows=selected.rows;
  const adjustments = s.adjustments.filter(
    (a) =>
      a.year === Number(year) &&
      (a.date
        ? inRange(a.date)
        : from === `${year}-04-01` && to === `${Number(year) + 1}-03-31`),
  );
  const salesProfit = sum(rows.map((r) => r.profit ?? 0)),
    adjustment = sum(adjustments.map((a) => a.amount));
  return {
    rows: rows.sort((a, b) => a.date.localeCompare(b.date)),
    historyOverlaps:selected.overlaps,
    adjustments,
    revenue: sum(rows.map((r) => r.revenue ?? 0)),
    cost: sum(rows.map((r) => r.cost ?? 0)),
    unknownRevenue: rows.some((r) => r.revenue == null),
    unknownCost: rows.some((r) => r.cost == null),
    pending: rows.filter((r) => r.profit == null).length,
    provisional: rows.some((r) => r.provisional),
    salesProfit,
    expenses: sum(rows.map(r=>r.expense||0)),
    adjustment,
    profit: salesProfit + adjustment,
    undated: s.adjustments.filter(
      (a) => a.year === Number(year) && !a.date && !adjustments.includes(a),
    ).length,
  };
}
// Test-only master entries can be real participants in an actual round.
// Promotion is a separate, explicit decision, retaining IDs and old receipts.
export function roundTestBuyers(s,round){
  const linked=new Set(Object.entries(round.orders||{}).filter(([,o])=>Object.values(o.quantities||{}).some(q=>q>0)).map(([id])=>id));
  for(const sale of s.sales||[])if(!sale.void&&sale.chargeRoundId===round.id&&sale.buyerId)linked.add(sale.buyerId);
  for(const e of s.events||[])if(e.roundId===round.id)for(const row of e.billing?.household||[])if(row.buyerId)linked.add(row.buyerId);
  return s.buyers.filter(b=>b.testOnly&&linked.has(b.id));
}
export function promoteRoundTestBuyers(s,round,confirmedIds){
  const required=roundTestBuyers(s,round),confirmed=new Set(confirmedIds||[]);
  if(required.length!==confirmed.size||required.some(b=>!confirmed.has(b.id)))
    throw Error('実績に切り替える購入者を確認し直してください');
  const normalized=name=>String(name||'').normalize('NFKC').replace(/[\s　]+/g,'');
  if(required.some(b=>s.buyers.some(other=>other.id!==b.id&&normalized(other.name)===normalized(b.name))))
    throw Error('同じ名前の購入者がいます。別人かどうかを確認してください');
  for(const b of required){b.testOnly=false;b.active=true;}
}
export function setTest(s, round, test) {
  if (round.test === test) return;
  if (s.rounds.some(r => r.id !== round.id && r.date === round.date && r.test === test))
    throw Error('同じ納品日に切替先の注文回があります。重複する注文を確認してください');
  const before = round.test;
  round.test = test;
  for (const e of s.events.filter((e) => round.eventIds.includes(e.id)))
    setEventTest(s, e, test);
  for (const st of s.stocks.filter(
    (st) => round.stockIds.includes(st.id) || st.roundId === round.id,
  ))
    st.test = test;
  for (const sale of s.sales.filter((x) => x.chargeRoundId === round.id)) {
    if (s.stocks.find((st) => st.id === sale.stockId).test !== test)
      throw Error(
        "集金に含まれる園内販売とテスト区分が異なります。先に販売記録の集金先を解除してください",
      );
  }
  // Other-sales entries belong to the delivery date and may allocate their
  // quantities to this round. Keep their classification in step with it.
  for (const item of s.otherSales || []) {
    if (item.date === round.date && item.test === before) item.test = test;
  }
}
export function setEventTest(s, e, test) {
  e.test = test;
  for (const st of s.stocks.filter((st) => st.eventId === e.id)) st.test = test;
}
export function validate(s) {
  if (s.schema !== 1 && s.schema !== 2) throw Error("未対応のデータ形式です");
  const unique = (rows, key = "id") => {
    if (new Set(rows.map((r) => r[key])).size !== rows.length)
      throw Error("同じデータが重複しています");
  };
  if(s.supplierMessagePresets){
    unique(s.supplierMessagePresets);
    if(s.supplierMessagePresets.some(x=>!x.id||typeof x.label!=='string'||!x.label.trim()||x.label.length>80||typeof x.text!=='string'||!x.text.trim()||x.text.length>4000))throw Error('発注定型文を確認してください');
  }
  if(s.supplierTemplates){
    unique(s.supplierTemplates);
    for(const t of s.supplierTemplates)if(!['bread','sweets'].includes(t.kind)||!Array.isArray(t.rows)||!t.rows.length||typeof t.pdf!=='string'||t.pdf.length>1200000||t.rows.some(row=>!row.id||!row.name||!Number.isFinite(row.y)||!Number.isFinite(row.qtyX)))throw Error('発注書の用紙を確認してください');
  }
  if(s.supplierDispatches){
    unique(s.supplierDispatches);
    for(const d of s.supplierDispatches)if(!s.rounds.some(r=>r.id===d.roundId)||d.status!=='sent'||!d.sentAt||!d.pdf||!Array.isArray(d.lines)||d.lines.some(x=>!x.productId||!Number.isSafeInteger(x.qty)))throw Error('送付済み発注書を確認してください');
  }
  for(const r of s.rounds||[])if(r.orderDeadlines){
    if(!Array.isArray(r.orderDeadlines.exceptions||[]))throw Error('別締切を確認してください');
    for(const d of [r.orderDeadlines.sweets,r.orderDeadlines.bread,r.orderDeadlines.supplier,r.orderDeadlines.supplierSweets,r.orderDeadlines.supplierBread,...(r.orderDeadlines.exceptions||[]).flatMap(x=>[x.date,x.supplierDate])].filter(Boolean))if(!/^\d{4}-\d{2}-\d{2}$/.test(d))throw Error('注文締切を確認してください');
  }
  [
    "products",
    "buyers",
    "rounds",
    "events",
    "stocks",
    "sales",
    "history",
    "adjustments",
  ].forEach((k) => unique(s[k]));
  unique(
    s.products.filter((p) => p.active !== false && !p.retiredDuplicate).map((p) => ({ name: normalize(p.name) })),
    "name",
  );
  const buyerNames = new Map();
  for (const buyer of s.buyers) {
    const key=normalize(buyer.name);
    buyerNames.set(key,[...(buyerNames.get(key)||[]),buyer]);
  }
  for (const people of buyerNames.values())
    if (people.length>1 && people.filter(p=>p.sameNameConfirmed).length<people.length-1)
      throw Error('同じ名前の購入者がいます。別人として登録する場合は確認してください');
  if (
    !Array.isArray(s.productImports) ||
    new Set(s.productImports).size !== s.productImports.length ||
    s.productImports.some((month) => !/^\d{4}-\d{2}$/.test(month))
  )
    throw Error("Excel取り込み月を確認してください");
  if(s.productImportHistory && (!Array.isArray(s.productImportHistory)||s.productImportHistory.some(x=>!x.id||!/^\d{4}-\d{2}$/.test(x.month)||!Array.isArray(x.products)||x.products.some(p=>!String(p.name||'').trim()||p.gross!=null&&!Number.isSafeInteger(p.gross)))))
    throw Error('商品表の取込履歴を確認してください');
  const date = (d) => {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
      Number.isNaN(new Date(d + "T00:00:00Z").valueOf()) ||
      new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d
    )
      throw Error("日付を確認してください");
  };
  for (const p of s.products) {
    if (!p.name.trim()) throw Error("商品名が必要です");
    if (p.gross != null) integer(p.gross, "税込価格");
    if (p.cost != null) integer(p.cost, "仕入単価");
    if (p.mode === "manual") integer(p.manual, "指定販売価格");
    if (p.start) date(p.start);
    if (p.end) date(p.end);
    if (p.start && p.end && p.end < p.start)
      throw Error("対象期間の終了日を確認してください");
    if (p.lifecycle && !["staple", "once", "seasonal", "permanent"].includes(p.lifecycle)) throw Error("商品区分を確認してください");
    if (p.lifecycle === "seasonal" && (!p.start || !p.end)) throw Error("期間商品の開始日と終了日が必要です");
  }
  for (const b of s.buyers) {
    if (!b.name.trim()) throw Error("購入者名が必要です");
    unique(b.fixed, "productId");
    for (const f of b.fixed) {
      integer(f.qty, "固定注文数");
      if (!s.products.some((p) => p.id === f.productId))
        throw Error("固定注文の商品が見つかりません");
    }
  }
  const links = [];
  for (const r of s.rounds) {
    date(r.date);
    if(r.pendingImports && (!Array.isArray(r.pendingImports)||new Set(r.pendingImports.map(x=>x.id)).size!==r.pendingImports.length||r.pendingImports.some(x=>!x.id||!String(x.raw||'').trim()||!Number.isSafeInteger(x.qty)||x.qty<0||!['','personal','sales','snack'].includes(x.kind)||x.buyerId&&!s.buyers.some(b=>b.id===x.buyerId))))
      throw Error('保留中の注文内容を確認してください');
    if (!["入力中", "注文確定", "納品済み", "精算済み"].includes(r.status))
      throw Error("注文状態が不正です");
    if(r.collectionClose){
      const close=r.collectionClose;
      if(!String(close.id||'').trim()||!/^\d{4}-\d{2}-\d{2}T/.test(close.at||'')||
        !close.balances||Array.isArray(close.balances)||typeof close.balances!=='object'||
        !Object.keys(close.balances).length||Object.entries(close.balances).some(([id,amount])=>!id||!Number.isSafeInteger(amount)||amount<=0||amount>100000000))
        throw Error('未収を残した終了記録を確認してください');
      if(close.history && (!Array.isArray(close.history)||close.history.some(h=>!String(h.id||'').trim()||!h.at||!h.balances||typeof h.balances!=='object')))
        throw Error('未収繰越の訂正履歴を確認してください');
    }
    unique(r.products);
    for (const p of r.products) {
      if (p.price == null) {
        if (s.stocks.some(st=>st.roundId===r.id&&st.productId===p.id&&st.qty>0&&!st.sourceOrderTransferId))
          throw Error(`${p.name}の販売価格を設定してください`);
      } else integer(p.price, "販売価格");
    }
    for (const [bid, o] of Object.entries(r.orders)) {
      if (!s.buyers.some((b) => b.id === bid))
        throw Error("購入者が見つかりません");
      for (const [pid, q] of Object.entries(o.quantities)) {
        integer(q, "注文数");
        if (!r.products.some((p) => p.id === pid))
          throw Error("注文回に商品がありません");
      }
      for (const [pid, q] of Object.entries(o.cutQuantities || {})) {
        integer(q, 'カット数量');
        if (!r.products.some(p=>p.id===pid&&p.name.includes('食パン')) || q > (o.quantities[pid] || 0))
          throw Error('カット数量は食パンの注文数以下にしてください');
        if (q > 0 && r.products.find(p=>p.id===pid).cutFee == null)
          throw Error('カット加算額を設定してください');
      }
    }
    for (const id of r.eventIds) {
      const e = s.events.find((e) => e.id === id);
      if (!e || e.test !== r.test)
        throw Error("納品書の行事区分を確認してください");
      links.push("e" + id);
    }
    for (const id of r.stockIds) {
      const st = s.stocks.find((x) => x.id === id);
      if (!st || st.eventId || st.test !== r.test)
        throw Error("納品書の園内販売区分を確認してください");
      links.push("s" + id);
    }
    if (r.invoice != null) {
      integer(r.invoice, "仕入税込総額");
      const d = invoiceDeductions(s, r);
      if (d != null && r.invoice < d)
        throw Error("仕入総額が行事・園内販売の仕入額より小さくなっています");
    }
    if (r.status === "精算済み" && r.invoice == null)
      throw Error("精算前に仕入税込総額を入力してください");
    if (r.status === "精算済み" && invoiceDeductions(s, r) == null && roundAccounting(s,r).method !== 'invoice')
      throw Error("精算前に用途別の仕入単価を確認してください");
  }
  if (new Set(links).size !== links.length)
    throw Error("同じ仕入を複数の納品書に含めることはできません");
  for (const e of s.events) {
    if (!e.name.trim() || !e.lines.length)
      throw Error("行事名と注文商品を入力してください");
    date(e.date);
    unique(e.lines);
    const fiscalReceipts=e.fiscalReceipts||[],fiscalCorrections=e.fiscalReceiptCorrections||[];
    if(new Set(fiscalReceipts.map(x=>x.id)).size!==fiscalReceipts.length||
      new Set(fiscalCorrections.map(x=>x.targetId)).size!==fiscalCorrections.length)
      throw Error('財政の受領・訂正履歴が重複しています');
    for(const receipt of fiscalReceipts){if(!String(receipt.id||'').trim()||!Number.isSafeInteger(receipt.amount)||receipt.amount<=0)throw Error('財政の受領額を確認してください');date(receipt.date);}
    for(const correction of fiscalCorrections)if(!fiscalReceipts.some(x=>x.id===correction.targetId)||!String(correction.reason||'').trim())throw Error('財政の受領訂正の理由を確認してください');
    const adjustments=e.fiscalAdjustments||[],adjustmentCorrections=e.fiscalAdjustmentCorrections||[];
    if(new Set(adjustments.map(x=>x.id)).size!==adjustments.length||new Set(adjustmentCorrections.map(x=>x.targetId)).size!==adjustmentCorrections.length)
      throw Error('財政の調整履歴が重複しています');
    for(const correction of adjustmentCorrections)if(!adjustments.some(x=>x.id===correction.targetId&&!x.settlement)||!String(correction.reason||'').trim())throw Error('財政の調整訂正を確認してください');
    for(const adjustment of adjustments){
      const line=e.lines.find(x=>x.id===adjustment.lineId),billed=(e.billing?.fiscal||[]).find(x=>x.lineId===adjustment.lineId)?.qty||0;
      if(!line||!Number.isSafeInteger(adjustment.qty)||adjustment.qty<1||adjustment.qty>billed||
        !Number.isSafeInteger(adjustment.amount)||adjustment.amount<0||!String(adjustment.reason||'').trim())throw Error('財政の調整対象と金額を確認してください');
      if(adjustment.settlement){date(adjustment.settlement.date);if(adjustment.settlement.amount!==adjustment.amount||!String(adjustment.settlement.method||'').trim())throw Error('財政の精算実績を確認してください');}
    }
    for(const line of e.lines){
      const qty=activeFiscalAdjustments(e).filter(x=>x.lineId===line.id).reduce((n,x)=>n+x.qty,0);
      if(qty>((e.billing?.fiscal||[]).find(x=>x.lineId===line.id)?.qty||0))throw Error('財政の調整数が元の請求数を超えています');
    }
    for (const l of e.lines) {
      if (!l.name.trim()) throw Error("行事の商品名を入力してください");
      integer(l.qty, "行事注文数");
      integer(l.used, "行事使用数");
      if (l.cost != null) integer(l.cost, "仕入単価");
      if ((e.snackDraft||e.billing?snackPurposeQuantity(e,l.id):l.used) + transferredQty(s, l.id) > receivedQuantity(l))
        throw Error("行事使用数と振替数が注文数を超えています");
    }
    if(e.billing){
      const preview=snackBillingPreview(s,e);
      if(e.billing.groups?.length&&!preview.complete)throw Error('共通単価の対象数と家庭への割当数を揃えてください。使用数を訂正する場合は請求の取消・再登録が必要です');
    }
  }
  if(new Set((s.otherSales||[]).map(x=>x.id)).size!==(s.otherSales||[]).length)throw Error('その他の販売記録が重複しています');
  for(const item of s.otherSales||[]){
    if(!String(item.id||'').trim()||typeof item.void!=='boolean')throw Error('その他の販売記録を確認してください');
    date(item.date);if(!String(item.name||'').trim())throw Error('その他の販売の商品名を入力してください');
    integer(item.qty,'その他の販売数量');integer(item.unitPrice,'その他の販売単価');integer(item.unitCost,'その他の販売原価');
    if(item.qty<1||!['paid','unpaid'].includes(item.paymentStatus)||typeof item.test!=='boolean')throw Error('その他の販売数量・受取状況を確認してください');
    if(!Array.isArray(item.history))throw Error('その他の販売の変更履歴を確認してください');
    if(item.paidExternalQty!=null&&(!Number.isSafeInteger(item.paidExternalQty)||item.paidExternalQty<0||item.paymentStatus!=='unpaid'))throw Error('その他商品の外部販売数を確認してください');
    if(item.origin!=null&&!['unknown','wappan','non-wappan'].includes(item.origin))throw Error('商品由来を確認してください');
    if(item.allocations!=null){
      if(!Array.isArray(item.allocations)||item.paymentStatus!=='unpaid'||
        new Set(item.allocations.map(a=>a.buyerId)).size!==item.allocations.length||
        item.allocations.some(a=>!s.buyers.some(b=>b.id===a.buyerId)||!Number.isSafeInteger(a.qty)||a.qty<1||
          !s.rounds.some(r=>r.id===a.chargeRoundId&&r.date===item.date&&r.test===item.test))||
        sum(item.allocations.map(a=>a.qty))+(item.paidExternalQty||0)>item.qty)throw Error('その他商品の個人請求先・数量を確認してください');
    }
  }
  for (const st of s.stocks) {
    if (!st.name.trim()) throw Error("園内販売の商品名を入力してください");
    date(st.date);
    integer(st.qty, "販売可能数");
    if (st.cost != null) integer(st.cost, "仕入単価");
    integer(st.price, "販売価格");
    if (stockRemaining(s, st) < 0) throw Error("販売数が在庫数を超えています");
    if (st.eventId) {
      const e = s.events.find((e) => e.id === st.eventId),
        l = e?.lines.find((l) => l.id === st.eventLineId);
      if (!l || st.cost == null || (st.qty > 0 && st.cost !== l.cost) || st.test !== e.test)
        throw Error("行事振替元と仕入単価・テスト区分が一致しません");
    }
  }
  for (const sale of s.sales) {
    date(sale.date);
    integer(sale.qty, "販売数");
    integer(sale.price, "販売価格");
    if (sale.cost != null) integer(sale.cost, "仕入単価");
    const st = s.stocks.find((st) => st.id === sale.stockId);
    if (!st || sale.qty < 1 || sale.date < st.date)
      throw Error("販売日・販売数を確認してください");
    if (sale.cost !== st.cost)
      throw Error("販売済み商品の単価は変更できません");
    const destinationType=sale.destinationType || (sale.pending?'unknown':sale.paid?'external':'buyer');
    const paymentStatus=sale.paymentStatus || (sale.pending?'unconfirmed':sale.paid?'paid':'later');
    if (!['buyer','external','unknown'].includes(destinationType)||!['paid','later','unconfirmed'].includes(paymentStatus)) throw Error("販売先・支払状態を確認してください");
    if (destinationType==='unknown' && (paymentStatus!=='unconfirmed'||sale.buyerId||sale.chargeRoundId)) throw Error("未確認販売を入金・請求扱いにはできません");
    if (destinationType==='external' && !String(sale.destinationName||sale.buyerName||'').trim()) throw Error("外部販売先の名称が必要です");
    if (destinationType==='buyer' && (paymentStatus!=='later'||!s.buyers.some((b) => b.id === sale.buyerId)))
      throw Error("購入者を選択してください");
    if (sale.chargeRoundId) {
      const r = s.rounds.find((r) => r.id === sale.chargeRoundId);
      if (!r || r.test !== st.test)
        throw Error("集金する注文回のテスト区分が一致しません");
    }
  }
  for (const h of s.history) {
    date(h.date);
    if (h.revenue == null) {
      if (h.cost != null)
        throw Error("利益のみの登録は販売額・仕入額とも不明にしてください");
      integer(h.profit, "利益", true);
    } else {
      integer(h.revenue, "販売額");
      integer(h.cost, "仕入額");
    }
  }
  for (const a of s.adjustments) {
    integer(a.year, "年度");
    integer(a.amount, "調整額", true);
    if (a.date) {
      date(a.date);
      if (fiscalYear(a.date) !== a.year)
        throw Error("調整日が対象年度の範囲外です");
    }
  }
  if (s.collectionEntries != null) {
    if (!Array.isArray(s.collectionEntries)) throw Error('集金履歴を確認してください');
    unique(s.collectionEntries);
    for (const entry of s.collectionEntries) {
      date(entry.date);
      integer(entry.received, '実際受取額', true);
      integer(entry.adjustment, '集金調整額', true);
      const round = s.rounds.find((r) => r.id === entry.roundId);
      if (!round || !s.buyers.some((b) => b.id === entry.buyerId) ||
        (!entry.received && !entry.adjustment) || !String(entry.note || '').trim())
        throw Error('集金履歴の注文回・購入者・金額・理由を確認してください');
      if(entry.itemId && !collectionDueItems({...s,collectionEntries:[]},entry.roundId,entry.buyerId).items.some(x=>x.id===entry.itemId)) throw Error('未収項目が見つかりません');
    }
  }
  unique(s.receivableItems||[]);
  for(const x of s.receivableItems||[]){
    date(x.date);integer(x.amount,'未収額');
    if(!x.amount||!s.buyers.some(b=>b.id===x.buyerId)||!String(x.reason||'').trim()||!String(x.note||'').trim()||
      !['opening','additional'].includes(x.kind)||x.kind==='additional'&&!s.rounds.some(r=>r.id===x.roundId)) throw Error('未収項目を確認してください');
  }
  unique(s.collectionReconciliations||[]);
  for(const x of s.collectionReconciliations||[]){
    integer(x.amount,'過去の受取確認額');
    if(!x.amount||!s.buyers.some(b=>b.id===x.buyerId)||!s.rounds.some(r=>r.id===x.roundId)||!String(x.note||'').trim())throw Error('過去の受取確認を確認してください');
  }
  validateCollectionWorkflow(s);
  validateCashSettlement(s);
  validateFulfillment(s);
  validateCommerce(s);
  if (s.schema===2 && (!Array.isArray(s.externalDestinations) || new Set(s.externalDestinations).size !== s.externalDestinations.length || s.externalDestinations.some(x=>!String(x).trim()))) throw Error("外部販売先候補を確認してください");
  Object.values(s.goals).forEach((v) => integer(v, "目標額"));
  return s;
}
