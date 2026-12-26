import React,{useEffect,useState} from 'react';
import {Modal,Field,Button,useApp,BuyerPicker} from './ui.jsx';
import {parseBatchOrder,applyBatchOrder,dismissPendingImport,addSpecialProduct,specialSaleReference,batchRowSignature,existingBatchOrder,batchProductQuery,batchProducts,reclassifyBuyerHeading} from './batch-import.js';
import {exactProductCandidates,productCandidates,relatedProducts,samePack,buyerCandidates,aliasKey} from './line-import.js';
import {productChoiceName} from './product-names.js';

const labels={personal:'個人注文',sales:'販売用',snack:'おやつ用'};
const complete=x=>x.kind&&x.productId&&x.qty>0&&(x.kind!=='personal'||x.buyerId);
const specialName=row=>/\d+\s*個\s*$/.test(row.raw)&&!/\d+\s*個/.test(row.productName)?`${row.productName} ${row.raw.match(/(\d+)\s*個\s*$/)[1]}個`:row.productName;
export function BatchImport({round,onClose}){
  const {state,save}=useApp();
  const draftKey=`wappan-batch-draft-${round.id}`;
  const draft=()=>{try{return JSON.parse(sessionStorage.getItem(draftKey)||'null');}catch{return null;}};
  const [text,setText]=useState(()=>draft()?.text||''),[rows,setRows]=useState(()=>draft()?.rows||null);
  const [editing,setEditing]=useState({}),[buyerEntry,setBuyerEntry]=useState(null),[savedCount,setSavedCount]=useState(0);
  const [special,setSpecial]=useState({});
  const [allProducts,setAllProducts]=useState({}),[search,setSearch]=useState({}),[listPage,setListPage]=useState({}),[choice,setChoice]=useState({}),[lowMatch,setLowMatch]=useState({}),[headingChoice,setHeadingChoice]=useState({});
  const products=batchProducts(state,round),allRoundProducts=batchProducts(state,round,{all:true});
  const pending=(round.pendingImports||[]).map(x=>{
    const options=productCandidates(batchProductQuery(x.raw),products,state.aliases?.products);
    const exact=exactProductCandidates(batchProductQuery(x.raw),products,state.aliases?.products);
    const productId=x.productId&&allRoundProducts.some(p=>p.id===x.productId&&samePack(batchProductQuery(x.raw),p))?x.productId:exact.length===1?exact[0].id:'';
    return {...x,pendingId:x.id,productId,options,held:!!x.manualHold||!productId||x.kind==='personal'&&!x.buyerId||!x.kind||!x.qty,ignored:false};
  });
  useEffect(()=>{if(rows?.length||text)sessionStorage.setItem(draftKey,JSON.stringify({text,rows}));else sessionStorage.removeItem(draftKey);},[text,rows,draftKey]);
  const sourcePackOK=(x,p)=>samePack(batchProductQuery(x.raw),p)&&samePack(x.productName||x.raw,p);
  const resolved=x=>({...x,held:!!x.manualHold||!complete(x)||!allRoundProducts.some(p=>p.id===x.productId&&sourcePackOK(x,p))});
  function edit(i,patch){
    setRows(current=>current.map((x,j)=>j===i?resolved({...x,...patch}):x));
  }
  function assignGroup(i,id){
    setRows(current=>current.map((x,j)=>{
      const base=current[i];if(!base||x.ignored||x.kind!=='personal')return x;
      const same=base.groupId!=null?x.groupId===base.groupId:
        base.buyerName&&x.buyerName===base.buyerName&&!current.slice(Math.min(i,j),Math.max(i,j)+1).some(y=>y.kind!=='personal'||y.buyerName!==base.buyerName);
      if(j!==i&&!same)return x;
      return resolved({...x,buyerId:id,confirmedBuyerAlias:base.buyerName||''});
    }));
  }
  function selectProduct(i,id,confirmed=false){
    const row=rows[i],p=allRoundProducts.find(x=>x.id===id);
    if(!id){edit(i,{productId:'',confirmedProductAlias:false});return;}
    if(!p||!sourcePackOK(row,p))return;
    const related=productCandidates(batchProductQuery(row.raw),products,state.aliases?.products).some(x=>x.id===id);
    if(!related&&!confirmed){setLowMatch({...lowMatch,[i]:id});return;}
    edit(i,{productId:id,ignored:false,confirmedProductAlias:false});
    setLowMatch({...lowMatch,[i]:''});setChoice({...choice,[i]:''});
  }
  const showPending=()=>{if(rows?.length||text){alert('編集中の内容を守るため、現在の確認を保存するか、未保存の作業をクリアしてから保留行を開いてください。');return;}setText('');setRows(pending);setEditing({});};
  const savable=rows?.filter(x=>!x.ignored&&!x.held&&complete(x)&&allRoundProducts.some(p=>p.id===x.productId&&sourcePackOK(x,p))&&!existingBatchOrder(state,round,x)&&!(round.pasteRows||[]).includes(batchRowSignature(x)))||[];
  const unresolved=rows?.filter(x=>!x.ignored&&(!complete(x)||x.held||!allRoundProducts.some(p=>p.id===x.productId&&sourcePackOK(x,p))||existingBatchOrder(state,round,x))&&!(round.pasteRows||[]).includes(batchRowSignature(x)))||[];
  const ready=rows?.some(x=>!x.ignored||x.pendingId);
  const group=x=>`${x.kind||'?'}:${x.groupId??''}:${x.buyerId||x.buyerName||''}`;
  const clear=()=>{if((text||rows?.length)&&!confirm('この貼り付け作業の未保存内容を消して、最初からやり直しますか？保存済みの注文と保留記録は残ります。'))return;sessionStorage.removeItem(draftKey);setText('');setRows(null);setEditing({});setSpecial({});setAllProducts({});setSearch({});setListPage({});setChoice({});setLowMatch({});setHeadingChoice({});setBuyerEntry(null);setSavedCount(0);};
  return <Modal title="注文内容を貼り付け" closeMessage="入力途中の内容はこの端末に保持して閉じます。あとで続きから再開できます。閉じますか？" onClose={onClose}>
    {(round.pendingImports||[]).length>0&&<div className="notice">保留中 {round.pendingImports.length}行。<button type="button" className="text-action" onClick={showPending}>保留行を確認</button>
      {round.pendingImports.map(row=><p key={row.id}>{row.raw} <button type="button" className="text-action" onClick={async()=>{
        if(!confirm(`保留行「${row.raw}」を取り下げますか？発注・請求には元から含まれていません。`))return;
        if(await save(s=>dismissPendingImport(s,round.id,row.id),'不要な保留行を取り下げ')){
          setRows(current=>current?.filter(x=>x.pendingId!==row.id)||null);
        }
      }}>この保留を取り下げる</button></p>)}
    </div>}
    <p className="muted">閉じても入力途中の内容はこの端末に残ります。保存済みの注文と保留記録は別に保持されます。</p>
    <textarea aria-label="注文内容" rows="5" value={text} onChange={e=>{setText(e.target.value);setRows(null);}} placeholder={'湯種食パン 1\nメロンパン 2\nガレット 1'} />
    <div className="inline"><Button secondary disabled={!text.trim()} onClick={()=>{if(rows?.length&&!confirm('貼り付け文章を再解析しますか？現在の未保存の行ごとの修正は置き換わります。共有保存済みの注文と保留記録は残ります。'))return;setRows(parseBatchOrder(text,state,round).map(x=>{const row={...x,kind:x.kind||'personal'};return {...row,held:!complete(row)};}));setEditing({});setAllProducts({});setSearch({});setListPage({});setChoice({});setLowMatch({});setHeadingChoice({});setSavedCount(0);}}>取込内容を確認</Button><button type="button" className="text-action" onClick={clear}>未保存の作業をクリア</button></div>
    {rows&&<>
      <h3>登録前の確認</h3>
      {rows.some(x=>x.held&&!x.ignored)&&<p role="status" className="batch-held-summary">保留 {rows.filter(x=>x.held&&!x.ignored).length}行：{rows.filter(x=>x.held&&!x.ignored).map(x=>x.productName||x.raw).join('、')}</p>}
      {!rows.length&&<p>商品と数量を読み取れませんでした。</p>}
      {savedCount>0&&<p role="status">今回保存済み {savedCount}行。残りはこの画面で続けて確認できます。</p>}
      {rows.map((row,i)=>{
        const previous=rows[i-1],heading=!previous||group(previous)!==group(row);
        const buyer=state.buyers.find(b=>b.id===row.buyerId);
        const matched=round.products.find(p=>p.id===row.productId);
        const reference=specialSaleReference(round,specialName(row)||'');
        const initialOptions=productCandidates(batchProductQuery(row.raw),products,state.aliases?.products);
        const packConflict=relatedProducts(batchProductQuery(row.raw),products).some(p=>!sourcePackOK(row,p));
        const searchKey=aliasKey(search[i]||'');
        const filtered=searchKey?products.filter(p=>[p.name,p.sourceName,...(p.verifiedImportNames||[])].some(n=>n&&aliasKey(n).includes(searchKey))).sort((a,b)=>Number(sourcePackOK(row,b))-Number(sourcePackOK(row,a))):listPage[i]!=null?products:[];
        const pageIndex=listPage[i]||0,results=filtered.slice(pageIndex*20,(pageIndex+1)*20);
        const selectedProduct=allRoundProducts.find(p=>p.id===row.productId);
        const options=selectedProduct&&!initialOptions.some(p=>p.id===selectedProduct.id)?[selectedProduct,...initialOptions]:initialOptions;
        return <React.Fragment key={row.pendingId||i}>
          {heading&&<h4 className="batch-import-group">{labels[row.kind]||'区分を確認'}{row.kind==='personal'&&`・${buyer?.name||row.buyerName||'購入者を確認'}`}</h4>}
          {heading&&row.kind==='personal'&&<div className="batch-buyer-add"><button type="button" className="text-action" onClick={()=>setBuyerEntry(buyerEntry===i?null:i)}>{row.buyerId?'このまとまりの購入者を変更':row.buyerName?row.buyerName+'さんを登録・選択':'このまとまりの購入者を選択'}</button>
            {buyerEntry===i&&<>{buyerCandidates(row.buyerName,state.buyers.filter(b=>!b.testOnly||round.test),state.aliases?.buyers).map(b=><Button key={b.id} secondary onClick={()=>{assignGroup(i,b.id);setBuyerEntry(null);}}>{b.name}さん</Button>)}<BuyerPicker key={row.buyerName} value={row.buyerId||''} allowAdd={!row.buyerId} initialAddOpen={!buyerCandidates(row.buyerName,state.buyers.filter(b=>!b.testOnly||round.test),state.aliases?.buyers).length} includeTest={round.test} suggestedName={row.buyerId?'':row.buyerName} onChange={id=>{assignGroup(i,id);setBuyerEntry(null);}}/></>}</div>}
          <div className="batch-import-row">
            <div className="batch-import-line">
              <span className="batch-import-name">{matched?productChoiceName(matched):row.productName||row.raw}</span>
              <span className="batch-import-qty">{row.qty||'—'}個</span>
              <span className={`batch-import-state ${row.held&&!row.ignored?'held':''}`}>{row.ignored?'除外':(round.pasteRows||[]).includes(batchRowSignature(row))?'保存済み':existingBatchOrder(state,round,row)?'保留（登録済みを確認）':row.held?'保留':complete(row)&&selectedProduct&&sourcePackOK(row,selectedProduct)?'保存対象':'要確認'}</span>
              <button type="button" className="text-action" aria-label={`${row.raw}を編集`} onClick={()=>setEditing({...editing,[i]:!editing[i]})}>{editing[i]?'閉じる':'編集'}</button>
            </div>
            {(editing[i]||!row.held&&!row.ignored&&!complete(row))&&<div className="batch-import-fields">
              <small className="batch-import-original">元の文章：{row.raw}</small>
              {!row.qty&&!row.productId&&!row.ignored&&<div className="batch-product-search">
                <button type="button" className="text-action" onClick={()=>setHeadingChoice({...headingChoice,[i]:headingChoice[i]===undefined?'':undefined})}>購入者の見出しとして修正</button>
                {headingChoice[i]!==undefined&&<><Field label="この見出しの購入者"><select value={headingChoice[i]} onChange={e=>setHeadingChoice({...headingChoice,[i]:e.target.value})}><option value="">選択</option>{state.buyers.filter(b=>!b.testOnly||round.test).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
                <Button secondary disabled={!headingChoice[i]} onClick={()=>setRows(current=>reclassifyBuyerHeading(current,i,headingChoice[i],row.raw))}>次の見出しまでまとめて修正</Button></>}
              </div>}
              <div className="batch-product-search">
                <Field label="商品"><select value={row.productId} onChange={e=>selectProduct(i,e.target.value)}><option value="">未登録・未確認</option>{options.map(p=><option key={p.id} value={p.id} disabled={!sourcePackOK(row,p)}>{productChoiceName(p)}{!sourcePackOK(row,p)?'（販売単位が異なります）':''}</option>)}</select></Field>
                <button type="button" className="text-action batch-all-products" onClick={()=>{setAllProducts({...allProducts,[i]:!allProducts[i]});setSearch({...search,[i]:search[i]??''});}}>すべての商品から探す</button>
                {allProducts[i]&&<><Field label="既存商品を検索"><input placeholder="商品名の一部" value={search[i]||''} onChange={e=>{setSearch({...search,[i]:e.target.value});setListPage({...listPage,[i]:undefined});setChoice({...choice,[i]:''});}}/></Field>
                  {(searchKey||listPage[i]!=null)?results.length?<div className="batch-search-results" role="group" aria-label="既存商品の検索結果">{results.map(p=><button type="button" key={p.id} disabled={!sourcePackOK(row,p)} aria-pressed={choice[i]===p.id} className={choice[i]===p.id?'chosen':''} onClick={()=>setChoice({...choice,[i]:p.id})}>{productChoiceName(p)}{!sourcePackOK(row,p)?'（販売単位が異なります）':''}</button>)}</div>:<small>一致する商品がありません。短い商品名でも検索できます。</small>:<button type="button" className="text-action" onClick={()=>setListPage({...listPage,[i]:0})}>商品一覧を表示</button>}
                  {filtered.length>20&&<div className="inline"><button type="button" className="text-action" disabled={pageIndex===0} onClick={()=>{setListPage({...listPage,[i]:pageIndex-1});setChoice({...choice,[i]:''});}}>前へ</button><small>{pageIndex*20+1}–{Math.min(filtered.length,(pageIndex+1)*20)} / {filtered.length}件</small><button type="button" className="text-action" disabled={(pageIndex+1)*20>=filtered.length} onClick={()=>{setListPage({...listPage,[i]:pageIndex+1});setChoice({...choice,[i]:''});}}>次へ</button></div>}
                  <Button secondary disabled={!choice[i]} onClick={()=>selectProduct(i,choice[i])}>選んだ商品を使用</Button></>}
                {lowMatch[i]&&<div role="alert" className="notice">元の文章と商品名が大きく異なります：{row.raw} → {products.find(p=>p.id===lowMatch[i])?.name}
                  <Button secondary onClick={()=>selectProduct(i,lowMatch[i],true)}>同じ商品と確認して使用</Button><button type="button" className="text-action" onClick={()=>setLowMatch({...lowMatch,[i]:''})}>取消</button></div>}
                {selectedProduct&&!row.ignored&&aliasKey(batchProductQuery(row.raw))!==aliasKey(selectedProduct.name)&&
                  <label className="check"><input type="checkbox" checked={!!row.confirmedProductAlias} onChange={e=>edit(i,{confirmedProductAlias:e.target.checked})}/>今後も必ずこの商品を指す別名として記憶する</label>}
                {selectedProduct&&<small>選択：{selectedProduct.name} ／ 注文 {row.qty||'未確認'}／{labels[row.kind]||'区分未確認'}{buyer?'・'+buyer.name:''}{!sourcePackOK(row,selectedProduct)&&'（元の販売単位と不一致。保存不可）'}</small>}
                {!row.productId&&<small>{initialOptions.length?'候補から商品を確認してください。':packConflict?'似た商品がありますが、販売単位が一致しません。':'商品候補がありません。既存商品を検索できます。'}</small>}
              </div>
              <Field label="扱い"><select value={row.ignored?'ignore':row.held?'hold':'save'} onChange={e=>edit(i,{ignored:e.target.value==='ignore',manualHold:e.target.value==='hold'})}><option value="save">注文として保存</option><option value="hold">保留</option><option value="ignore">除外</option></select></Field>
              <Field label="区分"><select value={row.kind} onChange={e=>edit(i,{kind:e.target.value,buyerId:e.target.value==='personal'?row.buyerId:''})}><option value="">未確認</option>{Object.entries(labels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
              {row.kind==='personal'&&<Field label="購入者"><select value={row.buyerId} onChange={e=>edit(i,{buyerId:e.target.value})}><option value="">未確認</option>{state.buyers.filter(b=>!b.testOnly||round.test).map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>}
              <Field label="数量"><input className="batch-import-quantity-input" type="number" inputMode="numeric" min="1" step="1" value={row.qty} onChange={e=>edit(i,{qty:Number(e.target.value)})}/></Field>
              {!row.productId&&<div className="batch-import-special"><button type="button" className="text-action" onClick={()=>setSpecial({...special,[i]:!special[i]})}>商品表にない販売単位を追加</button>
                {special[i]&&<>
                  <p className="muted">3個入りと1個入りは別商品です。価格未確認なら空欄で登録し、請求前に決められます。</p>
                  <Field label="商品名（販売単位を含む）"><textarea rows="2" value={row.specialName??specialName(row)??''} onChange={e=>edit(i,{specialName:e.target.value})}/></Field>
                  {reference!=null&&<small>この回で確認された販売実績：{reference}円。商品表の正式価格ではありません。</small>}
                  <Field label="今回の販売価格（分かる場合）"><input type="number" inputMode="numeric" min="0" value={(row.specialPrice===undefined?reference:row.specialPrice)??''} onChange={e=>edit(i,{specialPrice:e.target.value===''?null:Number(e.target.value)})}/></Field>
                  <Field label="仕入単価（分かる場合）"><input type="number" inputMode="numeric" min="0" value={row.specialCost??''} onChange={e=>edit(i,{specialCost:e.target.value===''?null:Number(e.target.value)})}/></Field>
                  <Button secondary onClick={async()=>{let id;if(await save(s=>{id=addSpecialProduct(s,round.id,row.specialName??specialName(row),row.specialPrice===undefined?reference:row.specialPrice,row.specialCost??null);},'特別な販売単位の商品を追加')){setRows(current=>current.map((x,j)=>j===i?{...x,productId:id,held:!!x.manualHold||!x.qty||(x.kind==='personal'&&!x.buyerId),productName:row.specialName??specialName(row)}:x));setSpecial({...special,[i]:false});}}}>この注文回に商品を追加</Button>
                </>}
              </div>}
            </div>}
          </div>
        </React.Fragment>;
      })}
      <p className="muted">保存対象 {savable.length}行／残る保留・要確認 {unresolved.length}行。保留は発注・請求に入りません。</p>
      <Button disabled={!ready||(!savable.length&&!unresolved.some(x=>!x.pendingId)&&!rows.some(x=>x.ignored&&x.pendingId))} onClick={async()=>{
        const normalized=rows.map(x=>({...x,ignored:x.ignored||(round.pasteRows||[]).includes(batchRowSignature(x)),held:!x.ignored&&(x.held||!complete(x)||!allRoundProducts.some(p=>p.id===x.productId&&sourcePackOK(x,p))||existingBatchOrder(state,round,x)),holdReason:existingBatchOrder(state,round,x)?'登録済み注文と照合':x.holdReason||''}));
        let kept=[];const count=savable.length;
        if(await save(s=>{applyBatchOrder(s,round.id,normalized);kept=structuredClone(s.rounds.find(r=>r.id===round.id).pendingImports||[]);},'貼り付け注文と保留行を保存')){
          setSavedCount(n=>n+count);
          const remain=normalized.filter(x=>!x.ignored&&x.held).map(x=>({...x,pendingId:x.pendingId||kept.find(p=>p.raw===x.raw&&p.kind===x.kind&&p.buyerId===(x.buyerId||'')&&p.buyerName===(x.buyerName||''))?.id}));
          setRows(remain.length?remain:null);if(!remain.length)setText('');setEditing({});setAllProducts({});setSearch({});setListPage({});setChoice({});setLowMatch({});setHeadingChoice({});
        }
      }}>保存</Button>
    </>}
  </Modal>;
}
