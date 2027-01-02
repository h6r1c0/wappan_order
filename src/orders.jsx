import {ConfirmedCorrectionReview} from './confirmed-correction-review.jsx';
import {roundProductChoices} from './procurement-groups.js';
import {OrderReviewEditor} from './order-review.jsx';
import {orderReviewAllowed} from './order-review.js';
import {billingAudit} from './collection-workflow.js';
import {client} from './store.js';
import {Shortage} from './shortage-ui';
import {receivedQuantity, updateDeliveryStatus} from './shortages';
import React, { useEffect, useState } from "react";
import { deliveryTotals, setSalesOrderQuantities, salesOrderQuantities, salesCutQuantities } from './commerce';
import {BatchImport} from './batch-import.jsx';
import {roundProgress,roundWorkSummary} from './round-progress.js';
import {RoundClosePrompt} from './round-close.jsx';
import {Sales} from './sales';
import {RoundCollections} from './collections';
import {Events} from './events';
import {Markets} from './markets';
import {ExcelImport} from './masters';
import {TaskIcon} from './task-icon';
import {PrintPrep} from './print-prep.jsx';
import {productDisplayName,productChoiceName} from './product-names.js';
import {OrderGuide,SupplierOrder} from './supplier-order.jsx';
import {defaultDeadlines,supplierSettings} from './supplier-order.js';
import {OrderTransfer,OrderTransferHistory} from './order-transfer.jsx';
import {estimatePrice} from './price-estimate.js';
import {externalSalesSummary} from './external-sales-summary.js';
import {ExternalCash,SupplierPayment} from './cash-settlement.jsx';
import {
  newRound,
  productAvailable,
  price,
  snapshot,
  orderDraft,
  orderAmount,
  unpricedOrderLines,
  roundRevenue,
  roundCost,
  roundAccounting,
  roundSettlementStatus,
  stockRemaining,
  productTotals,
  collections,
  collectionPosition,
  yen,
  today,
  invoiceDeductions,
  setTest,
  roundTestBuyers,
  promoteRoundTestBuyers,
  monthProductsImported,
  faxProducts,
} from "./domain";
import {
  useApp,
  Button,
  Field,
  Money,
  Qty,
  Check,
  Modal,
  Tag,
  ProductQuantityEditor,
  Summary,
  Empty,
  BuyerPicker,
  CollectionList,
  copyText,
} from "./ui";
const PURPOSES = ["個人注文", "販売用", "おやつ用"];
export function Orders() {
  const { state, save } = useApp();
  const [id, setId] = useState(null),
    [justCreated, setJustCreated] = useState(false),
    [creating, setCreating] = useState(false),
    [date, setDate] = useState(today()),
    [test, setIsTest] = useState(false),
    [closingId,setClosingId] = useState(null),
    [openStage,setOpenStage] = useState(null),
    [snackFocus,setSnackFocus] = useState(null);
  const r = state.rounds.find((r) => r.id === id);
  return r ? (
    <Round key={r.id} round={r} initialTab={justCreated ? "個人注文" : openStage} snackFocus={snackFocus?.roundId===r.id?snackFocus:null} onOpenSnack={focus=>{setSnackFocus(focus);setOpenStage('納品・精算');setId(focus.roundId);}} back={() => {setId(null);setJustCreated(false);setOpenStage(null);setSnackFocus(null);}} />
  ) : (
    <>
      <div className="round-list-heading"><h2 className="list-heading">進行中・過去の注文</h2><Button onClick={() => {setIsTest(false);setCreating(true);}}>注文回を作成</Button></div>
      {[...state.rounds]
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((r) => {
          const progress=roundProgress(state,r);
          return <div className="round-list-shell" key={r.id}><button
            className={`card clickable round-list-item status-${progress.status}`}
            key={r.id}
            onClick={() => {setJustCreated(false);setId(r.id);}}
          >
            <div className="line">
              <h2>{r.date.replaceAll("-", "/")} 着</h2>
              <Tag status={progress.status}>{progress.status}</Tag>
            </div>
            {r.test && <Tag status="テスト">テスト・年度集計対象外</Tag>}
            {progress.carry&&<Tag status="繰越">未収繰越あり</Tag>}
            <small className="round-next-step">{progress.status==='入力中'?'注文を入力':progress.status==='注文確定'?'次は欠品・納品確認':roundWorkSummary(state,r).join(' ／ ')||'納品・精算を確認'}</small>
            <span className="round-open" aria-hidden="true">›</span>
          </button>{progress.status==='集金中'&&progress.due.total>0&&<details className="round-list-menu"><summary>操作</summary><button type="button" className="text-action" onClick={()=>setClosingId(r.id)}>未収を残して今回分を終了</button></details>}</div>;
        })}
      {!state.rounds.length && (
        <Empty>納品日を選んで新しい注文を始めましょう。</Empty>
      )}
      {creating && (
        <Modal title="いつ届く分を注文しますか" onClose={() => setCreating(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const existing=state.rounds.find(r=>r.date===date&&r.test===test);
              if(existing){setCreating(false);setJustCreated(false);setId(existing.id);return;}
              const r = newRound(state, date, test, true);
              r.orderDeadlines=defaultDeadlines(date,supplierSettings(state));
              for (const buyer of state.buyers) for (const fixed of buyer.fixed || []) {
                if (fixed.qty > 0 && !r.products.some(p => p.id === fixed.productId))
                  throw Error(`${buyer.name}の固定注文の商品がこの注文回にありません。商品管理で商品ID・利用期間を確認してください`);
              }
              if (await save((s) => s.rounds.push(r), "注文回を作成")) {
                setCreating(false);
                setJustCreated(true);
                setId(r.id);
              }
            }}
          >
            <Field
              label="納品予定日"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Check
              label="テスト入力（年度実績へ含めない）"
              checked={test}
              onChange={setIsTest}
            />
            <small>{test?"練習用の注文回を作成します":"実際の注文回を作成します（年度集計の対象）"}</small>
            <Button type="submit">この納品日で注文を始める</Button>
          </form>
        </Modal>
      )}
      {closingId&&<RoundClosePrompt round={state.rounds.find(x=>x.id===closingId)} onClose={()=>setClosingId(null)} onResolve={issue=>{setOpenStage(issue.stage);setId(closingId);}}/>}
    </>
  );
}
function Round({ round: r, initialTab = null, snackFocus, onOpenSnack, back }) {
  const { state, save, notify, revision } = useApp();
  const progress=roundProgress(state,r);
  const [closing,setClosing]=useState(false),[activityLimit,setActivityLimit]=useState(3);
  const [recent,setRecent]=useState(null);
  useEffect(()=>{
    let active=true;
    client?.rpc('wappan_round_activity',{target_round:r.id,max_items:activityLimit}).then(({data,error})=>{
      if(active)setRecent(error?[]:data||[]);
    });
    return()=>{active=false;};
  },[r.id,revision,activityLimit]);
  const [collectionSessions,setCollectionSessions]=useState({}),[collectionReturn,setCollectionReturn]=useState('');
  const [tab, setTab] = useState(initialTab),
    [returnStage, setReturnStage] = useState(null),
    [adjustProduct, setAdjustProduct] = useState(null),
    [lastPurpose, setLastPurpose] = useState("個人注文"),
    [lastSavedBuyer, setLastSavedBuyer] = useState(null),
    [buyerId, setBuyerId] = useState(null),
    [draft, setDraft] = useState(null),
    [cutFees, setCutFees] = useState(() => Object.fromEntries(r.products.map(p => [p.id, p.cutFee ?? null]))),
    [personalClosed,setPersonalClosed] = useState(r.status!=='入力中'),
    [settings, setSettings] = useState(false),
    [products, setProducts] = useState(false), [lineImport,setLineImport]=useState(false), [excelImport,setExcelImport]=useState(false),
    [transferTarget,setTransferTarget]=useState(null);
  useEffect(()=>{
    if(!snackFocus||tab!=='納品・精算')return;
    const frame=requestAnimationFrame(()=>{
      const section=document.getElementById('snack-after-work');
      if(section){section.open=true;const target=Array.from(section.querySelectorAll('[data-snack-event]')).find(el=>el.dataset.snackEvent===snackFocus.eventId);(target||section).scrollIntoView({block:'start'});}
    });
    return()=>cancelAnimationFrame(frame);
  },[snackFocus,tab]);
  useEffect(()=>{if(r.status!=='入力中')setPersonalClosed(true);},[r.status]);
  const choose = (id, newBuyer) => {
    if (
      draft &&
      JSON.stringify(draft) !==
        JSON.stringify(
          orderDraft(
            state,
            r,
            state.buyers.find((b) => b.id === buyerId),
          ),
        ) &&
      !confirm("入力中の内容を保存せず、購入者を切り替えますか？")
    )
      return;
    setBuyerId(id);
    setDraft(
      orderDraft(state, r, newBuyer || state.buyers.find((b) => b.id === id)),
    );
    requestAnimationFrame(() => document.querySelector('.order-editor')?.scrollIntoView({block:'start'}));
  };
  const currentBuyer = state.buyers.find((b) => b.id === buyerId);
  const rows = collections(state, "", "", r.id, r.test);
  const finances = roundAccounting(state,r);
  const sales = state.sales.filter(x=>!x.void&&(r.stockIds.some(id=>id===x.stockId)||state.stocks.some(st=>st.id===x.stockId&&st.roundId===r.id&&st.sourceOrderTransferId)));
  const buyerSales = sales.filter(x=>x.destinationType==='buyer').reduce((n,x)=>n+x.qty*x.price,0);
  const paidSales = sales.filter(x=>x.destinationType!=='buyer'&&x.paymentStatus==='paid').reduce((n,x)=>n+x.qty*x.price,0);
  const otherSales = finances.onsite-buyerSales-paidSales;
  const stockCostIssues=finances.profit==null?r.stockIds.map(id=>state.stocks.find(st=>st.id===id)).filter(st=>!st||stockRemaining(state,st)>0&&st.cost==null):[];
  const eventCostIssues=finances.profit==null?r.eventIds.map(id=>state.events.find(e=>e.id===id)).filter(e=>e&&e.lines.some(l=>receivedQuantity(l)>0&&l.cost==null)):[];
  const profitIssues=[
    ...(r.invoice==null?['納品書の税込合計が未入力']:[]),
    ...(stockCostIssues.length?[`未販売在庫${stockCostIssues.length}品の原価が未登録です。納品書総額には売れていない分も含まれます。`]:[]),
    ...(eventCostIssues.length?[`おやつ・行事${eventCostIssues.length}件の原価が未登録です。`]:[]),
    ...(finances.profit==null&&r.invoice!=null&&!stockCostIssues.length&&!eventCostIssues.length?['販売日が異なる商品や振替の原価内訳を確認してください']:[]),
  ];
  const profitPending=r.eventIds.some(id=>{const event=state.events.find(e=>e.id===id);return event?.snackDraft&&!event.billing;})||
    sales.some(x=>x.destinationType==='unknown'||x.paymentStatus==='unconfirmed');
  const needsMonthlyProducts = r.productImportPending && !monthProductsImported(state, r.date);
  const monthLabel = `${Number(r.date.slice(5, 7))}月`;
  const activeStage = PURPOSES.includes(tab) ? "注文" : tab;
  const moveTo = (next) => {
    if(next!==tab&&document.querySelector('.snack-billing[data-unsaved="true"]')&&!confirm('編集中のおやつ仕分けがあります。途中保存してから移動してください。保存せず閉じますか？'))return;
    if(next!==tab&&document.querySelector('.sales-workspace[data-unsaved="true"]')&&!confirm('未保存の販売先・数量があります。入力を閉じて別の工程へ移動しますか？'))return;
    if (draft && JSON.stringify(draft) !== JSON.stringify(orderDraft(state, r, currentBuyer)) &&
      !confirm("未保存の個人注文を閉じますか？")) return;
    if (draft && next !== '個人注文') { setDraft(null); setBuyerId(null); }
    if (activeStage === '発注' && next === '販売用') setReturnStage('発注');
    else if (next === '発注') setReturnStage(null);
    setTab(next);
    if (next) requestAnimationFrame(() => document.querySelector('.stage.active > .stage-trigger')?.scrollIntoView({block:'start',behavior:'smooth'}));
    if (PURPOSES.includes(next)) setLastPurpose(next);
  };
  return (
    <>
      <button type="button" className="text-action back-link"
        onClick={() => {
          if(document.querySelector('.snack-billing[data-unsaved="true"]')&&!confirm('編集中のおやつ仕分けがあります。途中保存してから移動してください。保存せず閉じますか？'))return;
          if (
            draft && currentBuyer &&
            JSON.stringify(draft)!==JSON.stringify(orderDraft(state,r,currentBuyer)) &&
            !confirm("個人注文を閉じますか？未保存の数量変更は失われます。")
          )
            return;
          back();
        }}
      >
        ‹ 注文一覧へ
      </button>
      {collectionReturn&&tab!=='集金'&&<button type="button" className="text-action return-context" onClick={()=>moveTo('集金')}>元の集金へ戻る（受取額を保持）</button>}
      <div className="delivery-heading">
        <div><span className="eyebrow">納品予定日</span><h1>{r.date.replaceAll("-", "/")} 着</h1></div>
        <Button secondary onClick={() => setSettings(true)}>
          詳細
        </Button>
      </div>
      <p>
        <Tag status={progress.status}>{progress.status}</Tag> {r.test ? <Tag status="テスト">テスト・集計対象外</Tag> : <small>実績・年度集計対象</small>} {progress.carry&&<Tag status="繰越">未収繰越あり</Tag>}
      </p>
      {!!r.pendingImports?.length&&<button type="button" className="text-action round-pending-entry" onClick={()=>setLineImport(true)}>保留中の注文 {r.pendingImports.length}行を確認</button>}
      <details className="round-activity" open><summary>最近の操作{recent?.length?`（${recent.length}件）`:''}</summary>
        {recent===null?<small>読み込み中…</small>:recent.length?recent.map(x=><div className="round-activity-row" key={x.revision}>
          <span>{x.description}<small>{new Date(x.updated_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})} ／ {x.actor_account?`ログイン：${x.actor_account}`:'管理上の記録'}</small></span>
        </div>):<small>この注文回の保存履歴はありません。</small>}
        {recent?.length===activityLimit&&activityLimit<20&&<button type="button" className="text-action" onClick={()=>setActivityLimit(20)}>もっと見る ›</button>}
      </details>
      {r.note && <details className="round-note"><summary>この注文回のメモ</summary><p>{r.note}</p></details>}
      <div className="round-stage-jump" role="navigation" aria-label="この注文回の工程へ移動">
        {[['注文',lastPurpose],['発注','発注'],['納品・精算','納品・精算'],['集金','集金']].map(([label,target])=><button type="button" key={label}
          className={activeStage===label?'selected':''} aria-current={activeStage===label?'step':undefined}
          onClick={()=>moveTo(activeStage===label?null:target)}>{label}</button>)}
      </div>
      <div className="stage-list" aria-label="注文の工程">
        {["注文", "発注", "納品・精算", "集金"].map((stage, index) => (
          <section className={`stage stage-${index + 1} ${activeStage === stage ? "active" : ""}`} key={stage}>
            <button type="button" className="stage-trigger" aria-expanded={activeStage === stage}
              aria-controls={`stage-body-${index + 1}`}
              onClick={() => moveTo(activeStage === stage ? null : stage === "注文" ? lastPurpose : stage)}>
              <span className="stage-number">{String(index + 1).padStart(2, '0')}</span>
              <span>{stage}</span>
              <span className="stage-chevron" aria-hidden="true">{activeStage === stage ? "⌄" : "›"}</span>
            </button>
            {activeStage === stage && <div className="stage-content" id={`stage-body-${index + 1}`}>
              {stage === "注文" && <>
      {needsMonthlyProducts ? (
        <section className="monthly-import-callout">
          <div>
            <strong>{monthLabel}の商品を準備する</strong>
            <small>{monthLabel}の注文票を読み込みます。</small>
          </div>
          <Button onClick={() => setExcelImport(true)}><TaskIcon type="excel"/>{monthLabel}の商品表を取り込む</Button>
        </section>
      ) : <button type="button" className="text-action monthly-import-again" onClick={() => setExcelImport(true)}>
        Excelを追加・再取込 ›
      </button>}
              <OrderGuide round={r}/>
              <button type="button" className="text-action batch-import-entry" onClick={()=>setLineImport(true)}>注文内容を貼り付け{r.pendingImports?.length?` ／ 保留 ${r.pendingImports.length}行`:''}</button>
              <div className="purpose-grid" role="group" aria-label="注文の用途を選ぶ">
                {PURPOSES.map((label) => (
                  <button type="button" key={label} data-purpose={label}
                    className={`purpose ${tab === label ? "selected" : ""}`}
                    aria-pressed={tab === label}
                    onClick={() => moveTo(label)}>
                    <span>{label}</span>
                  </button>
                ))}
              </div></>}
      {tab==='販売用'&&<>{returnStage === '発注' && <button type="button" className="text-action return-context" onClick={() => moveTo('発注')}>‹ 発注一覧へ戻る</button>}
        <Sales roundId={r.id} phase="order" onManageProducts={() => setProducts(true)}/>
        {returnStage === '発注' && <button type="button" className="text-action return-context" onClick={() => moveTo('発注')}>‹ 発注一覧へ戻る</button>}</>}
      {tab==='おやつ用'&&<Events roundId={r.id} phase="order" onManageProducts={() => setProducts(true)}/>}
      {tab === "個人注文" && (
        <>
          {personalClosed&&<button type="button" className="text-action" onClick={()=>setPersonalClosed(false)}>注文を編集 ›</button>}
          {!personalClosed&&<>
          <section className="personal-start">
          <div className="section-head">
              <h2>購入者ごとの注文</h2>
            <div className="compact-actions">
              <button type="button" className="text-action" onClick={() => setProducts(true)}>＋ 商品が見つからない場合</button>
            </div>
          </div>
          <BuyerPicker value={buyerId} onChange={choose} includeTest={r.test} /></section>
          {draft && (
            <section className="card order-editor" data-unsaved={JSON.stringify(draft)!==JSON.stringify(orderDraft(state,r,currentBuyer))}>
              <h2>{currentBuyer?.name}さんの注文</h2>
              {currentBuyer?.fixed.some(
                (f) => !r.products.some((p) => p.id === f.productId),
              ) && (
                <p className="notice">
                  固定注文のうち、この回にない商品があります。「この納品日の商品」で追加してください。価格未確認の商品は先に商品管理で価格を設定してください。
                </p>
              )}
              {unpricedOrderLines(r,draft).length>0 &&
                <p className="notice compact-notice">⚠ 販売価格未確認：{unpricedOrderLines(r,draft).map(x=>`${x.name} ×${x.qty}`).join('、')}。商品は注文に残し、請求額は価格確定まで未確定です。</p>}
              <ProductQuantityEditor
                products={roundProductChoices(r,r.products,draft.quantities,r.orders[buyerId]?.quantities)}
                quantities={draft.quantities}
                onChange={(quantities) => setDraft({ ...draft, quantities,
                  cutQuantities: Object.fromEntries(Object.entries(draft.cutQuantities || {}).map(([id, qty]) => [id, Math.min(qty, quantities[id] || 0)])) })}
                startCollapsed
                emptyMessage="「この納品日の商品」から、販売価格が分かっている商品を追加してください。"
              />
              <div className="sticky-action">
                <span>
                  {unpricedOrderLines(r,draft).length?'判明分の小計（請求未確定）':'合計'} <strong>{yen(orderAmount({...r,products:r.products.map(p=>({...p,cutFee:cutFees[p.id]}))}, draft))}</strong>
                </span>
                <Button
                  disabled={r.products.some(p => draft.cutQuantities?.[p.id] > 0 && cutFees[p.id] == null)}
                  onClick={async () => {
                    if (
                      await save((s) => {
                        const round = s.rounds.find((x) => x.id === r.id);
                        for (const p of round.products) if (draft.cutQuantities?.[p.id] > 0 && cutFees[p.id] != null) {
                          p.cutFee = cutFees[p.id];
                          const master=s.products.find(x=>x.id===p.id);
                          if(master) master.cutFee=cutFees[p.id];
                        }
                        if (round.shortages?.length && JSON.stringify(round.orders[buyerId]?.quantities||{}) !== JSON.stringify(draft.quantities)) throw Error('欠品配分後は元の注文数を変更できません。欠品配分を修正してください');
                        for(const [pid,transferred] of Object.entries(round.orders[buyerId]?.transferredQuantities||{}))
                          if((draft.quantities[pid]||0)<transferred)throw Error('販売用へ振替済みの数量を下回る注文には変更できません');
                        round.orders[buyerId] = draft;
                      }, `${currentBuyer.name}の注文を保存`)
                    ) {
                        setLastSavedBuyer(buyerId);
                        setDraft(null);
                        setBuyerId(null);
                        requestAnimationFrame(() => document.querySelector('.personal-saved[open]')?.scrollIntoView({block:'nearest'}));
                    }
                  }}
                >
                  保存して次の購入者へ
                </Button>
              </div>
            </section>
          )}
          </>}
          {Object.keys(r.orders).length > 0 && <h3 className="saved-list-heading">今回の注文</h3>}
          {Object.entries(r.orders).map(([id, o]) => (
            <details className="personal-saved" key={`${id}-${id === lastSavedBuyer ? 'saved' : 'other'}`}
              open={id === lastSavedBuyer || undefined}>
              <summary className="completed-buyer">
                <span className="completed-buyer-name">{state.buyers.find((b) => b.id === id)?.name || o.name}</span>
                <strong>{unpricedOrderLines(r,o).length?'請求総額 未確定':yen(orderAmount(r, o))}</strong>
              </summary>
              <div className="saved-order-lines" aria-label={`${o.name}の注文内容`}>
                {r.products.filter(p => (o.quantities[p.id] || 0) > 0).map(p =>
                  <div className="saved-order-line" key={p.id}><span>{productDisplayName(p.name)}</span><strong>{o.quantities[p.id]}個</strong>
                    {r.status!=='入力中'&&(o.quantities[p.id]-(o.transferredQuantities?.[p.id]||0)>0)&&
                      <button type="button" className="text-action" onClick={()=>setTransferTarget({buyerId:id,productId:p.id})}>販売用へ振替 ›</button>}
                    <OrderTransferHistory sourceRound={r} buyerId={id} product={p}/>
                  </div>)}
                {!r.products.some(p => (o.quantities[p.id] || 0) > 0) && <small>注文商品はありません</small>}
                <button type="button" className="text-action" onClick={() => choose(id)}>注文を編集 ›</button>
              </div>
            </details>
          ))}
          {transferTarget&&<OrderTransfer sourceRound={r} buyerId={transferTarget.buyerId}
            product={r.products.find(p=>p.id===transferTarget.productId)} onClose={()=>setTransferTarget(null)}/>}
        </>
      )}
      {stage === "注文" && PURPOSES.includes(tab) && <div className="purpose-next" aria-label="ほかの注文用途">
        {PURPOSES.map((label,index) =>
          <button type="button" className={`text-action ${label === tab ? 'selected' : ''}`} aria-pressed={label===tab} key={label} onClick={() => moveTo(label)}>{['個人','販売','おやつ'][index]}</button>)}
      </div>}
      {tab === "集金" && (
        <>
          <div className="collection-total"><span>{rows.some(x=>x.unpriced.length)?'判明分の小計・請求未確定':'今回の請求合計'}</span>
            <strong>{yen(rows.reduce((a, b) => a + b.total, 0))}</strong></div>
          {(()=>{const external=externalSalesSummary(state,r);return <details className="collection-external"><summary>支払済・外部販売 <strong>{yen(external.total)}</strong></summary>
            {external.lines.length?external.lines.map((line,i)=><div key={i}>{productDisplayName(line.name)} {line.qty}個 × {yen(line.unitPrice)}{line.place?` ／ ${line.place}`:''}<strong>{yen(line.amount)}</strong></div>):<small>登録された外部販売はありません。</small>}
            <small>登録売上です。実際の受取現金と照合してください。個人未収には含みません。</small>
          </details>})()}
          <ExternalCash key={`external-cash:${r.id}`} round={r}/>
          <SupplierPayment key={`supplier:${r.id}`} round={r}/>
          <RoundCollections round={r} rows={rows} sessions={collectionSessions} initialFocus={collectionReturn}
            onDraft={(id,draft)=>setCollectionSessions(s=>({...s,[id]:draft}))}
            onSource={(kind,id,eventId,sourceRoundId)=>{
              setCollectionReturn(id);
              if(kind==='snack'){onOpenSnack({roundId:sourceRoundId,eventId});setTab('納品・精算');}
              else if(kind==='order'){setTab('個人注文');setPersonalClosed(false);choose(id);}
              else{setTab('納品・精算');requestAnimationFrame(()=>{document.getElementById('sales-after-work')?.setAttribute('open','');});}
            }}/>
          {progress.status==='集金中'&&progress.due.total>0&&<div className="round-carry-action"><span>今回分の未収 {progress.due.people.length}人・{yen(progress.due.total)}</span><button type="button" className="text-action" onClick={()=>setClosing(true)}>未収を残して今回分を終了 ›</button></div>}
          <button type="button" className="text-action"
            onClick={async () => {
              try {
                if(billingAudit(state,r.id).issues.length){notify('請求の未確定・案内額との差があります。集金前の確認から該当商品を確認してください。');document.querySelector('.billing-audit')?.scrollIntoView({block:'start'});return;}
                await copyText(
                  (r.reconciliationPending || rows.some(x=>x.unpriced.length) ? "照合用・未確定（未確認価格・販売用商品の個人割当を含まない）\n" : "") + rows.map((x) => `${x.name}　${x.unpriced.length?'請求総額 未確定':yen(x.total)}`).join("\n"),
                );
                notify("購入者別の請求額をコピーしました");
              } catch (e) {
                notify(e.message);
              }
            }}
          >
            購入者別の請求額をコピー ›
          </button>
        </>
      )}
      {tab === "発注" && (
        <>
          <h2>発注一覧</h2>
          {deliveryTotals(state,r).map((p) => (
            <div className="delivery-total-row" key={p.id}>
              <span className="delivery-name">{productChoiceName(p)}</span>
              <span className="delivery-parts">{[["個人",p.personal],["販売",p.sales],["おやつ",p.snack]].filter(([,n])=>n>0).map(([name,n])=>`${name}${n}`).join("｜")}</span>
              <strong className="delivery-amount">{p.qty}個</strong>
              {orderReviewAllowed(state,r) && <div className={`fax-adjust ${adjustProduct===p.id?'editing':''}`}>{adjustProduct===p.id ?
                <OrderReviewEditor key={p.id} round={r} total={p} onClose={()=>setAdjustProduct(null)}/> :
                <button type="button" className="text-action" aria-label={`${p.name}の注文数量を修正`} onClick={()=>setAdjustProduct(p.id)}>数量修正</button>}</div>}
            </div>
          ))}
          {!deliveryTotals(state,r).length && (
            <Empty>注文を入力すると商品別数量が表示されます。</Empty>
          )}
          <button type="button" className="text-action" onClick={() => moveTo("販売用")}>販売用の数量を変更 ›</button>
          <button type="button" className="text-action"
            onClick={async () => {
              try {
                await copyText(
                  `${r.date} 納品\n` +
                    deliveryTotals(state,r)
                      .map((p) => `${p.name}　${p.qty}`)
                      .join("\n"),
                );
                notify("コピーしました");
              } catch {
                notify("コピーできませんでした。ブラウザのコピー許可を確認してください。");
              }
            }}
          >
            商品名・数量をコピー ›
          </button>
          {import.meta.env.DEV && import.meta.env.VITE_CONFIRMED_CORRECTION_PREVIEW === "true" && r.status!=="入力中" && <ConfirmedCorrectionReview round={r}/>}
          <SupplierOrder round={r}/>
          {r.status === "入力中" && (
            <Button
              onClick={() =>
                save((s) => {
                  const round = s.rounds.find((x) => x.id === r.id);
                  round.status = "注文確定";
                  round.planned ??= structuredClone(round.orders);
                }, "注文確定")
              }
            >
              注文確定にする
            </Button>
          )}
        </>
      )}
      {tab === "納品・精算" && (
        <>
          <PrintPrep state={state} round={r}/>
          <SetPreparation roundId={r.id}/>
          <Shortage round={r}/>
          {r.shortageConfirmation && <>
          <Invoice key={`${r.id}-${r.invoice}`} round={r} />

          <details className="after-work" id="sales-after-work"><summary>販売用の仕分け</summary>
            <Sales roundId={r.id} phase="after"/>
            <details className="optional-market"><summary>販売場所を記録（任意）</summary><Markets roundId={r.id} section="places"/></details>
          </details>
          <details className="after-work" id="snack-after-work"><summary>おやつの仕分け</summary>
            <Events roundId={r.id} phase="after"/>
          </details>
          <section className="profit-card" aria-label="商品利益"><div className="profit-card-value"><span>商品利益{finances.profit!=null&&(profitPending||roundWorkSummary(state,r).some(x=>x.startsWith('販売用')))?'（現時点・販売実績確認中）':''}</span><strong>{yen(finances.profit)}</strong></div>
          <details className="profit-details"><summary>利益の内訳を見る</summary>
            <div className="grid2"><Summary label="売上合計" value={yen(finances.revenue)} />
              <Summary label="納品書の仕入額" value={yen(r.invoice)} /></div>
            {finances.profit!=null&&finances.method==='invoice'&&<p className="profit-result">納品書総額から計算。商品別の原価内訳は未確定のままです。</p>}
            <details className="profit-breakdown"><summary>売上の内訳</summary>
              <div className="line"><span>個人注文</span><strong>{yen(finances.personal)}</strong></div>
              <div className="line"><span>販売用を購入者へ請求</span><strong>{yen(buyerSales)}</strong></div>
              <div className="line"><span>販売済み・支払済み（個人請求外）</span><strong>{yen(paidSales)}</strong></div>
              {otherSales>0&&<div className="line"><span>販売先・支払未確認</span><strong>{yen(otherSales)}</strong></div>}
              <small>請求・現金受取・年度実績は別に管理します。販売待ちの在庫は売上に含みません。</small>
            </details>
            {profitIssues.length>0&&<div className="profit-issues"><strong>確認する項目</strong>{profitIssues.map((issue,i)=><p key={i}>{issue}</p>)}
              {stockCostIssues.length>0&&<details><summary>未登録の商品名</summary>{stockCostIssues.map(st=><p key={st?.id}>{st?.name||'販売用商品'}</p>)}</details>}
              {r.invoice==null&&<button type="button" className="text-action" onClick={()=>document.querySelector('.invoice-input-row input')?.focus()}>納品書の税込合計を入力 ›</button>}
              {stockCostIssues.length>0&&<button type="button" className="text-action" onClick={()=>{const el=document.getElementById('sales-after-work');el.open=true;requestAnimationFrame(()=>el.scrollIntoView({block:'start'}));}}>販売用の仕入単価を確認 ›</button>}
              {eventCostIssues.length>0&&<button type="button" className="text-action" onClick={()=>{const el=document.getElementById('snack-after-work');el.open=true;requestAnimationFrame(()=>el.scrollIntoView({block:'start'}));}}>おやつ用の仕入単価を確認 ›</button>}
              <small>金額がまだ分からなくても、ほかの作業は続けられます。</small></div>}
          </details></section>
          {r.planned && r.products.some((p) => Object.values(r.planned).some(o=>Object.hasOwn(o.quantities||{},p.id)) && (productTotals(r, r.planned).find((x) => x.id === p.id)?.qty||0)!==(productTotals(r).find((x) => x.id === p.id)?.qty||0)) && (
            <details>
              <summary>発注記録と現在の数量を照合</summary>
              <small>発注時の記録に商品がない場合は、追加注文と断定できません。欠品による実渡し数は欠品確認で扱います。</small>
              {r.products.map((p) => {
                const before =
                    productTotals(r, r.planned).find((x) => x.id === p.id)
                      ?.qty || 0,
                  after = productTotals(r).find((x) => x.id === p.id)?.qty || 0;
                  const recorded=Object.values(r.planned).some(o=>Object.hasOwn(o.quantities||{},p.id));
                  return !recorded||before === after ? null : (
                  <p key={p.id}>
                    {p.name}：{recorded?`${before}個`:'発注時の記録なし'} → 現在 {after}個
                  </p>
                );
              })}
            </details>
          )}
          </>}
        </>
      )}
            </div>}
          </section>
        ))}
      </div>
      {lineImport&&<BatchImport round={r} onClose={()=>setLineImport(false)}/>}
      {closing&&<RoundClosePrompt round={r} onClose={()=>setClosing(false)} onResolve={issue=>moveTo(issue.stage)}/>}
      {excelImport&&<ExcelImport targetRoundId={r.id} onClose={()=>setExcelImport(false)}/>}
      {settings && (
        <RoundSettings
          round={r}
          onClose={() => setSettings(false)}
          onDeleted={back}
        />
      )}{" "}
      {products && (
        <RoundProducts round={r} onClose={() => setProducts(false)} />
      )}
    </>
  );
}
function Invoice({ round: r }) {
  const { state, save } = useApp();
  const [invoice, setInvoice] = useState(r.invoice),
    [eventIds, setEvents] = useState(r.eventIds),
    [stockIds, setStocks] = useState(r.stockIds);
  const preview = { ...r, invoice, eventIds, stockIds },
    ded = invoiceDeductions(state, preview);
  const finances = roundAccounting(state, preview);
  const snackRows = state.events.filter(e => eventIds.includes(e.id));
  const salesRows = state.stocks.filter(st => stockIds.includes(st.id));
  const snackKnown = snackRows.every(e => e.lines.every(line => receivedQuantity(line)===0 || line.cost != null));
  const salesKnown = salesRows.every(st => receivedQuantity(st)===0 || st.cost != null);
  const snackCost = snackKnown ? snackRows.reduce((n,e) => n + e.lines.reduce((m,line) => m + receivedQuantity(line) * (line.cost||0),0),0) : null;
  const salesCost = salesKnown ? salesRows.reduce((n,st) => n + receivedQuantity(st) * (st.cost||0),0) : null;
  return (
    <form
      className="invoice-form"
      data-unsaved={
        invoice !== r.invoice ||
        JSON.stringify(eventIds) !== JSON.stringify(r.eventIds) ||
        JSON.stringify(stockIds) !== JSON.stringify(r.stockIds)
      }
      onSubmit={async (e) => {
        e.preventDefault();
        const nextStatus = r.status;
        await save((s) => {
          const round = s.rounds.find((x) => x.id === r.id);
          Object.assign(round, { invoice, eventIds, stockIds, status: nextStatus });
          updateDeliveryStatus(round);
          if (nextStatus !== "入力中")
            round.planned ??= structuredClone(round.orders);
        }, "納品・仕入額を保存");
      }}
    >
      <div className="invoice-input-row"><Money label="納品書の税込合計" value={invoice} onChange={setInvoice}/><Button type="submit">保存</Button></div>
      {r.invoice != null && <details><summary>仕入の内訳を見る</summary>
        <div className="cost-overview">個人注文 {yen(roundCost(state, preview))} ／ 販売用 {yen(salesCost)} ／ おやつ用 {yen(snackCost)}</div>
        {snackRows.map(e=><p key={e.id}>{e.name==='おやつ用'?'おやつ用':`おやつ用：${e.name}`}</p>)}
        {salesRows.map(st=><p key={st.id}>販売用：{st.name} ×{st.qty}</p>)}
        {ded == null && <small>{finances.method==='invoice'?'販売済み分を含む利益は納品書総額から計算できます。商品別原価は内訳が必要なときに確認します。':'用途別の仕入単価が必要な計算は、対象商品の原価を確認してください。'}</small>}
      </details>}
    </form>
  );
}
function RoundSettings({ round: r, onClose, onDeleted }) {
  const { state, save, notify } = useApp();
  const [date, setDate] = useState(r.date),
    [test, setIsTest] = useState(r.test),
    [note, setNote] = useState(r.note);
  const [confirmBuyers,setConfirmBuyers]=useState(false);
  const testBuyers=r.test&&!test?roundTestBuyers(state,r):[];
  return (
    <Modal title="注文の詳細" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (date === r.date && note === r.note && test === r.test) {
            notify(r.test ? 'テスト扱いのままです。実績にするにはチェックを外してから保存してください' : '変更はありません');
            return;
          }
          if(testBuyers.length&&!confirmBuyers)return;
          if (
            test !== r.test &&
            !confirm(
              test ? 'この注文回と関連する販売用・おやつ用をテスト扱いにしますか？' : 'この注文回と関連する販売用・おやつ用を実績に切り替えます。年度集計に反映されます。続けますか？',
            )
          )
            return;
          if (
            await save((s) => {
              const round = s.rounds.find((x) => x.id === r.id);
              if(round.test&&!test)promoteRoundTestBuyers(s,round,testBuyers.map(b=>b.id));
              Object.assign(round, { date, note });
              setTest(s, round, test);
            }, "注文回の設定を保存")
          )
            {notify(test ? "設定を保存しました（テスト・年度集計対象外）" : "設定を保存しました（実績・年度集計対象）");onClose();}
        }}
      >
        <Field
          label="納品予定日"
          type="date"
          required
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field label="メモ">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p>保存済みの区分：{r.test?"テスト・年度集計対象外":"実績・年度集計対象"}。業務の進捗とは別の設定です。</p>
        <Check
          label="テスト入力・年度集計から除外"
          checked={test}
          onChange={value=>{setIsTest(value);setConfirmBuyers(false);}}
        />
        {testBuyers.length>0&&<div className="notice"><p>この注文回にテスト専用の購入者がいます。実際の購入者として通常の注文でも選択できるようにします（履歴・購入者IDはそのまま）。</p><p>{testBuyers.map(b=>b.name).join("、")}</p><Check label="全員、実際の購入者であることを確認" checked={confirmBuyers} onChange={setConfirmBuyers}/></div>}
        <Button type="submit" disabled={!!testBuyers.length&&!confirmBuyers}>{r.test && !test ? '実績に切り替えて保存' : '設定を保存'}</Button>
      </form>
      {r.test && (
        <p className="notice">この注文回はテスト扱いで、年度集計には含まれていません。実際の注文として使う場合は、上の「テスト入力・年度集計から除外」のチェックを外し、「実績に切り替えて保存」を押してください。保存後に画面の「テスト」表示が消えたことを確認できます。</p>
      )}
      {r.test && (
        <Button
          danger
          secondary
          onClick={async () => {
            if (!confirm("このテスト注文回を削除しますか？")) return;
            if (
              await save((s) => {
                if (
                  r.eventIds.length ||
                  r.stockIds.length ||
                  s.sales.some((x) => x.chargeRoundId === r.id) ||
                  s.stocks.some((x) => x.roundId === r.id)
                )
                  throw Error(
                    "関連データがあるため削除できません。テスト扱いのまま残せば集計に含まれません。",
                  );
                s.rounds = s.rounds.filter((x) => x.id !== r.id);
              }, "テスト注文回を削除")
            ) {
              onClose();
              onDeleted();
            }
          }}
        >
          テスト注文回を削除
        </Button>
      )}
    </Modal>
  );
}
function RoundProducts({ round: r, onClose }) {
  const { state, save } = useApp();
  const [items, setItems] = useState(structuredClone(r.products));
  return (
    <Modal title="この納品日の商品・価格" onClose={onClose}>
      <p className="muted">
        この納品日だけの商品候補と価格です。ここから外しても商品マスターや過去履歴は消えません。価格を変えると、この納品日の集金額が再計算されます。
      </p>
      {items.map((p) => (
        <div className="card" key={p.id}>
          <strong>{p.name}</strong>
          {p.priceSource==='manual'&&p.price!=null&&(()=>{const cost=p.cost??state.products.find(x=>x.id===p.id)?.cost;const proposal=estimatePrice(state.products,cost);
            return proposal?<details className="price-suggestion"><summary>今回の販売実績 {yen(p.price)} ／ 仕入からの参考推定 {yen(proposal.price)}</summary>仕入単価 {yen(cost)}。既知の{proposal.count}商品から税込約{yen(proposal.gross)}、販売 {yen(proposal.price)}。推定との差額があっても保存済みの販売価格は変更しません。</details>:null;
          })()}
          {p.price == null && p.referenceEstimate && <small>前回採用した価格：{yen(p.referenceEstimate.price)}。今回の仕入単価・販売単位を確認してください。</small>}
          {p.price == null && (() => {const cost=p.cost ?? state.products.find(x=>x.id===p.id)?.cost;
            const proposal=estimatePrice(state.products,cost);
            return proposal ? <div className="price-suggestion"><span>販売価格の候補：<strong>{yen(proposal.price)}</strong>（税込推定 {yen(proposal.gross)}）</span>
              <button type="button" className="text-action" onClick={()=>setItems(items.map(x=>x.id===p.id?{...x,price:proposal.price,priceSource:'estimate',priceEstimate:{...proposal,cost,adoptedAt:new Date().toISOString()}}:x))}>この価格を採用</button>
              <details><summary>推定の根拠</summary>仕入単価 {yen(cost)}と既知の{proposal.count}商品から倍率 {proposal.multiplier.toFixed(3)}。別商品を除いて検証：販売価格一致 {proposal.exact}/{proposal.count}、税込平均誤差 {proposal.meanError.toFixed(1)}円。販売単位・税区分を確認してください。</details>
            </div> : cost != null ? <small>仕入単価 {yen(cost)}。十分な価格比較ができません。販売価格を決めて入力してください。</small> : null;
          })()}
          <Money
            label={`${p.name} 販売価格`}
            value={p.price}
            onChange={(price) =>
              setItems(items.map((x) => (x.id === p.id ? { ...x, price, priceSource:'manual' } : x)))
            }
          />
          <Button
            secondary
            onClick={() => {
              if (
                Object.values(r.orders).some((o) => o.quantities[p.id]) ||
                Object.values(r.planned || {}).some((o) => o.quantities[p.id]) ||
                state.stocks.some(
                  (stock) => stock.roundId === r.id && stock.productId === p.id && stock.qty > 0,
                ) ||
                state.events.some(
                  (event) =>
                    event.roundId === r.id &&
                    event.lines.some((line) => line.productId === p.id && line.qty > 0),
                )
              ) {
                alert("この納品日で数量を入力済みのため、候補から外せません。数量を0にしてから操作してください。");
                return;
              }
              setItems(items.filter((x) => x.id !== p.id));
            }}
          >
            この納品日の候補から外す
          </Button>
        </div>
      ))}
      <h3>商品を追加</h3>
      {state.products
        .filter((p) => productAvailable(p, r.date, r.id) && !items.some((x) => x.id === p.id))
        .map((p) => (
          <Button
            secondary
            key={p.id}
            disabled={price(p) == null && !(p.lifecycle === 'permanent' && p.cost != null)}
            onClick={() => setItems([...items, snapshot(p,{snackOnly:true})])}
          >
            ＋ {p.name} {price(p) == null ? "（おやつ用のみ・販売価格未確認）" : yen(price(p))}
          </Button>
        ))}
      <Button
        onClick={async () => {
          if (items.some(p=>r.products.some(old=>old.id===p.id&&old.price!==p.price)) &&
            (r.invoice || state.collectionEntries?.some(entry=>entry.roundId===r.id))) {
            alert('請求・受取済みの価格は、この画面で変更できません。元の請求と受取を保持し、訂正履歴から差額を確認してください。');return;
          }
          if (
            items.some((p) =>
              r.products.some((x) => x.id === p.id && x.price !== p.price),
            ) &&
            Object.keys(r.orders).length &&
            !confirm(
              "入力済みの購入者の集金額も再計算されます。この回の価格を変更しますか？",
            )
          )
            return;
          if (
            await save((s) => {
              const round = s.rounds.find((x) => x.id === r.id);
              round.products = faxProducts(items);
              for(const p of items.filter(p=>p.priceSource==='estimate'&&p.priceEstimate)){
                const master=s.products.find(x=>x.id===p.id);
                if(master)master.lastEstimated={roundId:r.id,price:p.price,cost:p.priceEstimate.cost,at:p.priceEstimate.adoptedAt};
              }
              for (const order of [
                ...Object.values(round.orders),
                ...Object.values(round.planned || {}),
              ]) {
                for (const id of Object.keys(order.quantities)) {
                  if (
                    !items.some((p) => p.id === id) &&
                    order.quantities[id] === 0
                  )
                    delete order.quantities[id];
                }
              }
            }, "注文回の商品を保存")
          )
            onClose();
        }}
      >
        この納品日の商品を保存
      </Button>
    </Modal>
  );
}

function SetPreparation({roundId}) {
  const {state}=useApp();
  const hasSets=state.bundles.some(b=>(b.roundId||state.markets.find(m=>m.id===b.marketId)?.roundId)===roundId);
  return <details className="set-preparation"><summary>セット販売 {hasSets?'（設定あり）':''} ›</summary><Markets roundId={roundId} section="sets"/></details>;
}
