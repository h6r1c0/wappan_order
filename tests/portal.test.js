import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {fixture,demoNow} from '../portal/fixture.js';
import {submit,ownReceipt,responseBatch} from '../portal/protocol.js';
import {previewBatch,applyBatch,faxPreview} from '../portal/import.js';
import {makeCatalog,invitation} from '../portal/catalog.js';
import {createDemoServer} from '../portal/local-server.js';
import {roundRevenue} from '../src/domain.js';
const id=()=>randomUUID(),hash='mock-secret-hash';
const body=(p,changes,over={})=>({requestId:id(),orderId:id(),name:'購入者A',catalogId:p.catalog.id,version:p.catalog.version,expected:0,changes,...over});
const section=(lines=[],pause=false,note='')=>({lines,pause,note});
const opts=f=>({fixed:f.fixed});
test('注文票順・通常包装・掲載外希望・価格のみの投影',()=>{
 const f=fixture(),c=f.portal.catalog;
 assert.deepEqual(c.products.filter(p=>p.category==='bread'&&p.listed).map(p=>p.id),['heidi','walnut','melon']);
 assert.equal(c.products.find(p=>p.id==='season').wish,true);assert.equal(c.products.some(p=>p.id==='special'),false);
 assert.equal(JSON.stringify(c).includes('cost'),false);assert.equal(JSON.stringify(c).includes('購入者'),false);
 const msg=invitation([c],{now:demoNow,urlFor:()=> 'URL'});assert.match(msg,/1\/13/);assert.match(msg,/1\/20/);assert.doesNotMatch(msg,/1\/15|1\/22/);
});
test('二重送信・本人変更キー・古いversion・カテゴリー独立・締切',()=>{
 const {portal:p}=fixture(),b=body(p,{bread:section([{id:'walnut',qty:2}]),sweets:section([{id:'cookie',qty:1}])});
 const r=submit(p,b,hash,demoNow);assert.deepEqual(submit(p,b,hash,demoNow),r);assert.equal(p.history.length,1);
 assert.throws(()=>ownReceipt(p,r.orderId,'wrong'),/見つかりません/);
 assert.throws(()=>submit(p,{...b,requestId:id(),expected:1},'wrong',demoNow),/変更用/);
 p.catalog.categories.find(x=>x.id==='sweets').closed=true;p.catalog.version++;
 assert.throws(()=>submit(p,{...b,requestId:id(),expected:1},hash,demoNow),/更新/);
 assert.throws(()=>submit(p,body(p,{sweets:section([])},{orderId:r.orderId,expected:1}),hash,demoNow),/受付終了/);
 const n=submit(p,body(p,{bread:section([])},{orderId:r.orderId,expected:1}),hash,demoNow);
 assert.deepEqual(n.sections.sweets,r.sections.sweets);assert.equal(n.sections.bread.lines.length,0);
 assert.throws(()=>submit(p,body(p,{bread:section([{id:'melon',qty:1}])}),hash,Date.parse('2027-01-21T00:00:00+09:00')),/受付終了/);
});
test('休止だけ・本人照合・未回答固定継続・手入力と金銭保護・再取込・希望確認',()=>{
 const f=fixture(),p=f.portal;
 const a=submit(p,body(p,{bread:section([{id:'heidi',qty:2},{id:'wish',qty:1}],true)}),hash,demoNow);
 p.catalog.categories[0].closed=true;
 const batch=responseBatch(p,'bread',demoNow);
 const before=structuredClone(f.state);
 let q=previewBatch(f.state,batch,p.catalog,opts(f));assert.equal(q.held.length,1);assert.equal(q.changes.length,0);
 let o={...opts(f),pauseVerified:[a.orderId]};q=previewBatch(f.state,batch,p.catalog,o);assert.equal(q.held.length,0);assert.equal(q.proposals[0].wishes.length,1);
 let next=applyBatch(f.state,batch,p.catalog,o,q);
 assert.deepEqual(f.state,before);assert.equal(next.rounds[0].orders['sample-a'].quantities.walnut,0);assert.equal(next.rounds[0].orders['sample-a'].quantities.heidi,2);assert.equal(next.rounds[0].orders['sample-b'].quantities.cookie,1);
 assert.equal(next.rounds[0].orders['sample-a'].quantities.wish,undefined);assert.equal(roundRevenue(next.rounds[0]),1160);
 assert.equal(previewBatch(next,batch,p.catalog,o).proposals.length,0);
 o={...o,approveWishes:[a.orderId+':wish']};q=previewBatch(next,batch,p.catalog,o);assert.equal(q.held.length,0);
 next=applyBatch(next,batch,p.catalog,o,q);assert.equal(next.rounds[0].orders['sample-a'].quantities.wish,1);
 assert.equal(faxPreview(next,next.rounds[0]).find(x=>x.productId==='heidi').quantity,2);
 for(const k of ['buyers','products','sales','stocks','collectionEntries','supplierPayments','history'])assert.deepEqual(next[k],before[k]);
});
test('異なる注文を自動統合しない・誤価格を保留・部分成功',()=>{
 const f=fixture(),p=f.portal;
 submit(p,body(p,{bread:section([{id:'melon',qty:1}])}),hash,demoNow);
 submit(p,body(p,{bread:section([{id:'heidi',qty:1}])}),hash,demoNow);
 submit(p,body(p,{bread:section([{id:'melon',qty:1}])},{name:'購入者B'}),hash,demoNow);
 p.catalog.categories[0].closed=true;const b=responseBatch(p,'bread',demoNow);
 let q=previewBatch(f.state,b,p.catalog,opts(f));assert.equal(q.held.length,2);assert.equal(q.proposals.length,1);
 let next=applyBatch(f.state,b,p.catalog,opts(f),q);assert.equal(next.rounds[0].orders['sample-b'].quantities.melon,1);
 q=previewBatch(next,b,p.catalog,opts(f));assert.equal(q.held.length,2);assert.equal(q.proposals.length,0);
 const bad=structuredClone(b);bad.responses=[bad.responses[2]];bad.responses[0].section.lines[0].price=1;assert.equal(previewBatch(f.state,bad,p.catalog,opts(f)).held.length,1);
});
test('例外締切、未準備用紙の掲載順未確定を停止',()=>{
 const f=fixture(),r=f.state.rounds[0];r.orderDeadlines={bread:'2027-01-18',exceptions:[{label:'限定',date:'2027-01-13'}]};
 assert.throws(()=>makeCatalog(f.state,r,{catalogId:'a',version:1}),/別締切/);
 r.orderDeadlines={bread:'2027-01-18'};const c=makeCatalog(f.state,r,{catalogId:'a',version:1,specialOnlyIds:['special']});assert.equal(c.categories[0].date,'2027-01-18');
 f.state.supplierTemplates[0].rows.push({name:'架空の未登録パン'});assert.throws(()=>makeCatalog(f.state,r,{catalogId:'a',version:1}),/未照合/);
});
test('実HTTP・SQLite隔離受付、係認証、別カテゴリー送信済みと取込',async()=>{
 const d=createDemoServer();await new Promise(r=>d.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+d.server.address().port;
 const key=randomBytes(32).toString('hex');const req=async(path,b,token)=>{const res=await fetch(base+path,{method:b?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(b?{body:JSON.stringify(b)}:{})});return {status:res.status,value:await res.json()};};
 try{
  const c=(await req('/api/catalog')).value;assert.equal((await req('/api/staff')).status,403);
  let b=body({catalog:c},{bread:section([{id:'melon',qty:2}]),sweets:section([{id:'cookie',qty:1}])});
  const a=await req('/api/order',b,key);assert.equal(a.status,200);assert.deepEqual(await req('/api/order',b,key),a);
  assert.equal((await req('/api/order/'+b.orderId,undefined,'bad')).status,409);
  assert.equal((await req('/api/staff/close',{category:'sweets'},d.token)).status,200);
  const v=await req('/api/staff/preview',{category:'sweets'},d.token);assert.equal(v.status,200);assert.equal(v.value.preview.changes[0].after,1);
  assert.equal((await req('/api/staff/import',{category:'sweets',...v.value},d.token)).status,200);
  const s=await req('/api/staff/sent',{category:'sweets'},d.token);assert.equal(s.status,200,JSON.stringify(s));
  assert.equal(s.value.dispatches.length,1);assert.equal(s.value.catalog.categories[1].status,'sent');
  const catalog=(await req('/api/catalog')).value;
  const change=body({catalog},{bread:section([{id:'melon',qty:3}])},{orderId:b.orderId,expected:1});
  assert.equal((await req('/api/order',change,key)).status,200);
  await req('/api/staff/close',{category:'bread'},d.token);const br=await req('/api/staff/preview',{category:'bread'},d.token);assert.equal(br.status,200,JSON.stringify(br));assert.equal(br.value.preview.changes[0].after,3);
  const imported=await req('/api/staff/import',{category:'bread',...br.value},d.token);assert.equal(imported.status,200,JSON.stringify(imported));
  assert.equal(d.read().state.rounds[0].orders['sample-a'].quantities.cookie,1);assert.equal(d.read().state.rounds[0].orders['sample-a'].quantities.melon,3);
 }finally{d.close();}
});
test('受付済み価格を保持し、価格変更後の数量増減を無断確定しない',()=>{
 const p=fixture().portal;
 const a=submit(p,body(p,{bread:section([{id:'melon',qty:1}])}),hash,demoNow);
 p.catalog.products.find(x=>x.id==='melon').price=200;
 p.catalog.version++;
 const b=submit(p,body(p,{bread:section([{id:'melon',qty:1}],false,'補足')},{orderId:a.orderId,expected:1}),hash,demoNow);
 assert.equal(b.sections.bread.lines[0].price,170);
 assert.throws(()=>submit(p,body(p,{bread:section([{id:'melon',qty:2}])},{orderId:a.orderId,expected:2}),hash,demoNow),/価格・包装/);
});
test('締切変更後に古い画面は拒否、再案内は同一日付、収集後は再変更不可',async()=>{
 const d=createDemoServer();await new Promise(r=>d.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+d.server.address().port;
 const req=async(path,b,token)=>{const res=await fetch(base+path,{method:b?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(b?{body:JSON.stringify(b)}:{})});return {status:res.status,value:await res.json()};};
 try{
  const c=(await req('/api/catalog')).value,key=randomBytes(32).toString('hex');
  const old=body({catalog:c},{bread:section([{id:'melon',qty:1}])});
  const altered=await req('/api/staff/deadline',{category:'bread',date:'2027-01-19',revision:0},d.token);
  assert.equal(altered.status,200);assert.match(altered.value.invitation,/1\/19/);assert.equal(altered.value.catalog.categories[0].date,'2027-01-19');
  assert.equal((await req('/api/order',old,key)).status,409);
  const p=(await req('/api/catalog')).value;const b=body({catalog:p},{bread:section([{id:'melon',qty:1}])});
  const results=await Promise.all([req('/api/order',b,key),req('/api/order',b,key)]);assert.deepEqual(results[0],results[1]);
  await req('/api/staff/close',{category:'bread'},d.token);
  assert.equal((await req('/api/staff/deadline',{category:'bread',date:'2027-01-20',revision:2},d.token)).status,409);
  assert.deepEqual(await req('/api/order',b,key),results[0]);assert.equal(d.read().portal.history.length,1);
 }finally{d.close();}
});
test('既存の販売・おやつ・FAX・納品数量と欠品連絡をつなぎ、入金未確認の差引を断定しない',async()=>{
 const {setSalesOrderQuantities,setSnackOrderQuantities}=await import('../src/commerce.js');
 const {applyShortage,shortageRecipients}=await import('../src/shortages.js');
 const {shortageNotices}=await import('../portal/notice.js');
 const {planDispatch}=await import('../src/supplier-order.js');
 const f=fixture(),p=f.portal;
 submit(p,body(p,{bread:section([{id:'melon',qty:2}])}),hash,demoNow);p.catalog.categories[0].closed=true;
 const batch=responseBatch(p,'bread',demoNow),o=opts(f),q=previewBatch(f.state,batch,p.catalog,o);
 const s=applyBatch(f.state,batch,p.catalog,o,q),r=s.rounds[0];
 setSalesOrderQuantities(s,r.id,{melon:1});setSnackOrderQuantities(s,r.id,{melon:1});
 const plan=planDispatch(s,r,s.supplierTemplates[0]);assert.equal(plan.lines.find(x=>x.id==='melon').qty,4);assert.equal(plan.issues.length,0);
 r.status='注文確定';r.planned=structuredClone(r.orders);
 const recipients=shortageRecipients(s,r,'melon');const allocation=Object.fromEntries(recipients.map(x=>[x.key,x.kind==='buyer'?1:x.qty]));
 const record=applyShortage(s,r.id,'melon',3,allocation,'manual',recipients);
 const notes=shortageNotices(record);assert.equal(notes.length,1);assert.match(notes[0].text,/1販売単位のお渡し/);assert.doesNotMatch(notes[0].text,/差し引|返金済|充当済/);
 assert.deepEqual(s.collectionEntries,f.state.collectionEntries);assert.equal(r.orders['sample-a'].quantities.melon,2);
});
test('受付から既存仕分け・販売貼付・請求・現金・仕入振込・年度実績まで架空記録で通す',async()=>{
 const {setSalesOrderQuantities,deliveryTotals}=await import('../src/commerce.js');
 const {planDispatch,recordDispatch}=await import('../src/supplier-order.js');
 const {renderSupplierPdf,toBase64}=await import('../src/supplier-pdf.js');
 const {PDFDocument}=await import('pdf-lib');
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const fs=await import('node:fs/promises');
 const {sortingPrintRows}=await import('../src/print-prep.js');
 const {parseSalesPaste,planSalesPaste,applySalesPaste}=await import('../src/sales-paste.js');
 const {billingAudit,confirmBilling,receiveFullCollection}=await import('../src/collection-workflow.js');
 const {collectionPosition,report,validate,stockRemaining}=await import('../src/domain.js');
 const {externalCashPosition,recordExternalCash,supplierPosition,recordSupplierPayment}=await import('../src/cash-settlement.js');
 const f=fixture(),p=f.portal;
 submit(p,body(p,{bread:section([{id:'melon',qty:2}])}),hash,demoNow);
 p.catalog.categories[0].closed=true;
 const batch=responseBatch(p,'bread',demoNow),o=opts(f);
 const s=applyBatch(f.state,batch,p.catalog,o,previewBatch(f.state,batch,p.catalog,o)),r=s.rounds[0];
 setSalesOrderQuantities(s,r.id,{melon:2});
 assert.equal(deliveryTotals(s,r).reduce((sum,x)=>sum+x.qty,0),6);
 for(const template of s.supplierTemplates){
  const plan=planDispatch(s,r,template);assert.equal(plan.issues.length,0);
  // Synthetic blank input, NOT a supplier original. Verify the existing PDF
  // renderer and exact quantity positions; the real form remains untested here.
  const source=await PDFDocument.create();source.addPage([841.89,595.28]);
  const sheet={...template,pdf:toBase64(await source.save())};
  const pdf=await renderSupplierPdf(sheet,plan,{customer:'架空の父母の会',greeting:'確認用'},r.date,{fontBytes:await fs.readFile('src/assets/fonts/NotoSansJP-Regular.ttf')});
  assert.equal((await PDFDocument.load(pdf)).getPageCount(),1);
  const doc=await getDocument({data:new Uint8Array(pdf)}).promise;
  const texts=(await (await doc.getPage(1)).getTextContent()).items;
  for(const placement of plan.placements){const row=sheet.rows.find(x=>x.id===placement.rowId);assert.ok(texts.some(t=>t.str===String(placement.qty)&&Math.abs(t.transform[4]-(row.qtyX-4))<1&&Math.abs(t.transform[5]-(595.28-row.y-2))<1),'quantity position');}
  await doc.destroy();
  recordDispatch(s,{id:'proof-'+template.id,roundId:r.id,kind:template.kind,sentAt:new Date(demoNow).toISOString(),lines:plan.lines.map(x=>({productId:x.id,name:x.name,qty:x.qty,slicedQty:x.slicedQty||0,orderedBefore:x.ordered,orderedCutBefore:x.orderedCut})),pdf:toBase64(pdf)});
 }
 const sent=structuredClone(s.supplierDispatches);
 r.planned=structuredClone(r.orders);r.status='納品済み';r.shortageConfirmation='none';r.invoice=600;
 const sorted=sortingPrintRows(s,r);assert.match(JSON.stringify(sorted),/購入者A/);assert.match(JSON.stringify(sorted),/メロンパン/);
 const txt='【購入者への振り分け】\nメロンパン 1個\n購入者B 1\n【支払い済み】\nメロンパン 1個 1';
 const rows=parseSalesPaste(txt,s,r),saleOptions={date:r.date},salePlan=planSalesPaste(s,r.id,rows,saleOptions);
 assert.deepEqual(salePlan.issues,[]);assert.deepEqual(salePlan.rowIssues,{});assert.deepEqual(salePlan.stockIssues,{});
 assert.equal(salePlan.personal,170);assert.equal(salePlan.paid,170);
 applySalesPaste(s,r.id,rows,saleOptions,'fictional-sale-batch',salePlan);
 assert.equal(stockRemaining(s,s.stocks.find(x=>x.productId==='melon')),0);
 const audits=billingAudit(s,r.id).buyers;assert.equal(audits.find(x=>x.buyerId==='sample-a').expected,680);assert.equal(audits.find(x=>x.buyerId==='sample-b').expected,590);
 assert.equal(s.collectionEntries.length,0);
 assert.equal(externalCashPosition(s,r).sales,170);assert.equal(externalCashPosition(s,r).received,0);
 for(const a of audits){assert.equal(confirmBilling(s,r.id,a.buyerId,a.expected).status,'confirmed');receiveFullCollection(s,r.id,a.buyerId);assert.equal(collectionPosition(s,r.id,a.buyerId).balance,0);}
 assert.equal(s.collectionEntries.reduce((n,x)=>n+x.received,0),1270);
 recordExternalCash(s,r.id,170,'架空の現金受渡し',r.date,'fictional-cash');assert.equal(externalCashPosition(s,r).remaining,0);
 recordSupplierPayment(s,r.id,600,r.date,'架空の仕入振込','fictional-supplier');assert.equal(supplierPosition(s,r).remaining,0);
 const fiscal=report(s,'2026-04-01','2027-03-31',2026);
 assert.equal(fiscal.revenue,1440);assert.equal(fiscal.cost,600);assert.equal(fiscal.profit,840);
 assert.deepEqual(s.supplierDispatches,sent);validate(JSON.parse(JSON.stringify(s)));
 assert.throws(()=>previewBatch(s,batch,p.catalog,o),/送付済み/);
});
