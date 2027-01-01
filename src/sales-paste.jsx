import React,{useMemo,useRef,useState} from 'react';
import {Button,Field,Modal,useApp} from './ui';
import {yen,uid} from './domain';
import {productDisplayName} from './product-names.js';
import {applySalesPaste,parseSalesPaste,planSalesPaste,pasteStocks,pasteProductOptions,pasteBuyerOptions,SALES_PASTE_DESCRIPTION} from './sales-paste.js';

export function SalesPaste({roundId}){
 const {state,save}=useApp(),round=state.rounds.find(r=>r.id===roundId);
 const [open,setOpen]=useState(false),[source,setSource]=useState(''),[parsed,setParsed]=useState(null),[date,setDate]=useState(round?.date||''),[edit,setEdit]=useState(-1),[showAll,setShowAll]=useState(false),[confirmedStocks,setConfirmedStocks]=useState([]),[confirmedCash,setConfirmedCash]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),request=useRef(null);
 const stocks=round?pasteStocks(state,round):[],plan=useMemo(()=>parsed?planSalesPaste(state,roundId,parsed,{date,confirmedStocks,confirmedCash}):null,[state,roundId,parsed,date,confirmedStocks,confirmedCash]);
 const ready=plan&&!plan.issues.length&&!Object.keys(plan.stockIssues).length&&!Object.keys(plan.rowIssues).length;
 const update=(i,patch)=>{setParsed(p=>({...p,rows:p.rows.map((r,j)=>j===i?{...r,...patch}:r)}));setConfirmedStocks([]);setConfirmedCash(false);request.current=null;};
 const updateSupplement=(g,i,stockId)=>{setParsed(p=>({...p,supplements:p.supplements.map((s,j)=>j===g?{...s,rows:s.rows.map((r,k)=>k===i?{...r,stockId}:r)}:s)}));request.current=null;};
 const begin=()=>{if(document.querySelector('.sales-workspace[data-unsaved="true"]')){setNotice('手動の割当入力が残っています。先に保存・取消してから貼り付けてください。');return;}setOpen(true);setNotice('');setDate(round.date);setSource('');setParsed(null);setEdit(-1);setShowAll(false);setConfirmedCash(false);setConfirmedStocks([]);request.current=null;};
 const close=()=>{if(!lock.current)setOpen(false);};
 if(!round||!['納品済み','精算済み'].includes(round.status)||round.collectionClose)return null;
 const personalGroups=plan?.groups.filter(g=>g.kind==='buyer')||[],groupedBuyers=new Map();
 for(const g of personalGroups){groupedBuyers.set(g.buyerId,(groupedBuyers.get(g.buyerId)||0)+g.qty*g.price);}
 const presentNames=(rows)=>rows.map(s=>s.destinationType==='buyer'?(state.buyers.find(b=>b.id===s.buyerId)?.name||'購入者'):s.pending||s.destinationType==='unknown'?'購入者未確認':s.paid?'支払い済み '+(s.destinationName||''):s.destinationName||'販売先未確認');
 return <div className="sales-paste-entry">
   <Button secondary onClick={begin}>販売記録を貼り付け</Button>
   {notice&&<p role="status">{notice}</p>}
   {open&&<Modal title="園内販売記録を貼り付け" onClose={close}>
    <p><strong>{round.date}着 {round.test?'（テスト）':''}</strong>　納品済みの販売用在庫から割り当てます。</p>
    <Field label="実際の販売日" type="date" value={date} onChange={e=>{setDate(e.target.value);setConfirmedStocks([]);setConfirmedCash(false);request.current=null;}}/>
    {!parsed?<><Field label="販売記録の文章"><textarea rows={10} value={source} placeholder={'【購入者への振り分け】\n商品名\n購入者名 1\n\n【支払い済み】\n商品名 2'} onChange={e=>setSource(e.target.value)}/></Field>
      <Button disabled={!source.trim()} onClick={()=>{setParsed(parseSalesPaste(source,state,round));setEdit(-1);request.current=null;}}>販売内容を確認</Button></>:
    <>
     <div className="sales-paste-overview"><strong>個人に請求 {yen(plan.personal)}</strong><strong>支払い済み {yen(plan.paid)}</strong>
      <small>今回追加：個人 {yen(plan.newPersonal)} ／ 支払い済み {yen(plan.newPaid)}。支払い済み分は再集金しません。商品単価と実際の受取額が異なる場合は保存せず照合してください。</small></div>
     {plan.issues.map((x,i)=><p className="notice" role="alert" key={i}>{x}</p>)}
     <button className="text-action" type="button" disabled={busy} onClick={()=>{if(confirm('確認画面での修正は破棄し、元の文章を編集しますか？')){setParsed(null);setConfirmedStocks([]);setConfirmedCash(false);request.current=null;}}}>元の文章を修正する</button>
     {plan.cashReview.length>0&&<details open={!confirmedCash}><summary>既存の入金・販売記録を照合（{plan.cashReview.length}件）</summary>
      {plan.cashReview.map((x,i)=><p key={i}>{x.date||round.date} {state.buyers.find(b=>b.id===x.buyerId)?.name||x.name||x.destinationName||'受取記録'} {yen(x.received??x.amount??(x.qty||0)*(x.unitPrice??x.price??0))}</p>)}
      <label><input type="checkbox" checked={confirmedCash} onChange={e=>{setConfirmedCash(e.target.checked);request.current=null;}}/>今回追加する支払い済み分と既存の受取・販売に重複がないことを確認した</label>
     </details>}
     {plan.stockSummaries.filter(x=>plan.stockIssues[x.stockId]||x.existing||x.pending).map(({stockId:id})=>{const problems=plan.stockIssues[id]||[];const st=stocks.find(x=>x.id===id),existing=state.sales.filter(x=>x.stockId===id&&!x.void),names=presentNames(existing);return <section className="card sales-paste-problem" key={id}><strong>{productDisplayName(st?.name||'商品')}</strong>{problems.map((p,i)=><p key={i} className="notice">{p}</p>)}{existing.map((x,i)=><p key={x.id}>{names[i]} {x.qty}個 × {yen(x.price)}　{x.date}</p>)}{!!existing.length&&<label><input type="checkbox" checked={confirmedStocks.includes(id)} onChange={e=>{setConfirmedStocks(v=>e.target.checked?[...v,id]:v.filter(x=>x!==id));request.current=null;}}/>既存分はこの文章に含まれている（追加ではなく照合）</label>}</section>;})}
     <button type="button" className="text-action" onClick={()=>setShowAll(x=>!x)}>{showAll?'認識済み行を閉じる':'認識済み '+(parsed.rows.length-Object.keys(plan.rowIssues).length)+'行を表示'}</button>
     {parsed.rows.map((row,i)=>({row,i})).filter(({i})=>showAll||plan.rowIssues[i]||edit===i).map(({row,i})=>{const st=stocks.find(s=>s.id===row.stockId),b=state.buyers.find(x=>x.id===row.buyerId),bad=plan.rowIssues[i],show=edit===i||!!bad&&!row.ignored;
       const recommended=pasteProductOptions(state,round,row.productRaw).options.map(p=>p.id),people=pasteBuyerOptions(state,row.buyerRaw).map(p=>p.id);
       return <div className={'sales-paste-row '+(bad?'needs-review':'')} key={i}>
        <div className="sales-paste-row-head"><div><strong>{st?st.name:row.productRaw||'商品未確認'}</strong><small>{row.ignored?'対象外':row.kind==='paid'?'支払い済み':b?.name||row.buyerRaw||'購入者未確認'}　{row.qty}販売単位 {st&&!row.ignored?'× '+yen(st.price)+' ＝ '+yen(row.qty*st.price):''}</small></div><button type="button" className="text-action" onClick={()=>setEdit(edit===i?-1:i)}>{show?'閉じる':'訂正'}</button></div>
        {bad?.map((x,j)=><p className="notice" key={j}>{x}</p>)}
        {show&&<div className="sales-paste-edit"><small>原文：{row.productRaw} ／ {row.raw}</small>
         <Field label="販売用商品（同じ表記の未確定行にも反映）"><select value={row.stockId} onChange={e=>{const id=e.target.value;setParsed(p=>({...p,rows:p.rows.map((x,j)=>j===i||(!x.stockId&&x.productRaw===row.productRaw)?{...x,stockId:id}:x)}));setConfirmedStocks([]);setConfirmedCash(false);request.current=null;}}><option value="">商品を選ぶ</option>{[...stocks].sort((a,b)=>Number(recommended.includes(b.id))-Number(recommended.includes(a.id))).map(s=><option key={s.id} value={s.id}>{s.name}（{yen(s.price)}）</option>)}</select></Field>
         <Field label="処理区分"><select value={row.kind} onChange={e=>update(i,{kind:e.target.value})}><option value="buyer">購入者に請求</option><option value="paid">支払い済み</option></select></Field>
         {row.kind==='buyer'&&<Field label="購入者"><select value={row.buyerId} onChange={e=>update(i,{buyerId:e.target.value,confirmInactive:false})}><option value="">購入者を選ぶ</option>{[...state.buyers].sort((a,b)=>Number(people.includes(b.id))-Number(people.includes(a.id))).map(p=><option key={p.id} value={p.id}>{p.name}{p.active===false||p.testOnly?'（通常選択外）':''}</option>)}</select></Field>}
         {row.kind==='buyer'&&b&&(b.active===false||b.testOnly&&!round.test)&&!row.confirmInactive&&<Button secondary onClick={()=>{setParsed(p=>({...p,rows:p.rows.map(x=>x.buyerId===b.id?{...x,confirmInactive:true}:x)}));request.current=null;}}>この回の{b.name}への割当を確認（設定は変更しない）</Button>}
         <Field label="販売数量" type="number" value={row.qty} onChange={e=>update(i,{qty:Number(e.target.value)})}/>
         {row.listed!=null&&<p>原文単価 {yen(row.listed)}（今回の単価と異なる場合は元記録を照合）</p>}
         <label><input type="checkbox" checked={row.ignored} onChange={e=>update(i,{ignored:e.target.checked})}/>この行を対象外にする</label>
        </div>}
       </div>;
     })}
     {!!parsed.supplements.length&&<details open={plan.supplements.some(x=>x.issues.length)}><summary>支払い済みの内訳補足（追加登録なし）</summary>{parsed.supplements.map((s,g)=><section key={g}><strong>{s.name}　{yen(s.total)} ／ 照合 {yen(plan.supplements[g]?.calculated)}</strong>{plan.supplements[g]?.issues.map((x,i)=><p className="notice" key={i}>{x}</p>)}{s.rows.map((r,i)=><div key={i}><small>{r.raw} {r.qty}販売単位</small>{!r.stockId&&<Field label="内訳の商品"><select value={r.stockId} onChange={e=>updateSupplement(g,i,e.target.value)}><option value="">商品を選ぶ</option>{stocks.map(st=><option key={st.id} value={st.id}>{st.name}</option>)}</select></Field>}</div>)}</section>)}</details>}
     {!!plan.stockSummaries.length&&<details><summary>商品ごとの保存後在庫</summary>{plan.stockSummaries.map(x=><p key={x.stockId}>{productDisplayName(x.name)}　今回 {x.add}個 ／ 既存 {x.existing}個 ／ 残り {x.after}個</p>)}</details>}
     {!!groupedBuyers.size&&<details><summary>購入者別の販売分請求</summary>{[...groupedBuyers].map(([id,amount])=><p key={id}>{state.buyers.find(x=>x.id===id)?.name} {yen(amount)}</p>)}</details>}
     <div className="sticky-action"><span>{ready?'確認済みの販売記録':plan.duplicate?'保存済み':'確認が必要です'}</span><Button disabled={!ready||busy} onClick={async()=>{
      if(lock.current||!ready)return;lock.current=true;setBusy(true);
      try{request.current??=uid();const options={date,confirmedStocks,confirmedCash};
       if(await save(s=>applySalesPaste(s,roundId,parsed,options,request.current,plan),SALES_PASTE_DESCRIPTION)){setNotice('販売記録を保存しました。請求・支払い済み・残数に反映しています。');setOpen(false);}
      }finally{lock.current=false;setBusy(false);}
     }}>販売記録を一括保存</Button></div>
    </>}
   </Modal>}
 </div>;
}
