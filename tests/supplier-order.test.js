import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState} from '../src/domain.js';
import {defaultDeadlines,deadlines,guideText,neededLines,planDispatch,dispatchCautions,recordDispatch,acceptDispatchCorrection,rememberProductSourceTemplate,supplierTemplateAvailable} from '../src/supplier-order.js';
import {renderSupplierPdf,toBase64,supplierFormKind} from '../src/supplier-pdf.js';
import {PDFDocument} from 'pdf-lib';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import fs from 'node:fs/promises';

const state=()=>{
  const s=initialState();
  s.rounds=[{id:'nov',date:'2026-11-27',test:true,products:[
    {id:'walnut-1',name:'くるみパン 1個入り',category:'パン'},
    {id:'walnut-2',name:'くるみパン 2個入り',category:'パン'},
    {id:'cookie',name:'F.T.エスプレッソクッキー',category:'焼き菓子'},
  ],orders:{b:{quantities:{'walnut-1':3,'walnut-2':2,cookie:5}}},eventIds:[],stockIds:[]}];
  return s;
};
const template={id:'template',name:'11月注文書.pdf',month:'2026-11',kind:'bread',pdf:'a',rows:[{id:'walnut',name:'くるみパン 2個',y:100,qtyX:315},{id:'cookie',name:'F.T.エスプレッソクッキー 約60g',y:140,qtyX:720}]};
test('配置未確認の季節菓子別用紙を定番用紙の座標で自動記入しない',()=>{
 assert.equal(supplierFormKind('2026年冬期 定番菓子 注文書'),'sweets');
 assert.equal(supplierFormKind('わっぱん注文書 2026年11月お届け'),'bread');
 assert.throws(()=>supplierFormKind('2026年冬期 季節菓子 注文書'),/別用紙は記入位置を未確認/);
 const s=state();
 assert.equal(supplierTemplateAvailable({...template,name:'季節菓子の別用紙.pdf'},'2026-11'),false);
 assert.throws(()=>planDispatch(s,s.rounds[0],{...template,name:'季節菓子の別用紙.pdf'},['walnut-2']),/別用紙は記入位置を未確認/);
});
test('商品表PDFから同じ元用紙を一度だけ保存し、冬期だけ次月にも使う',()=>{
 const s=initialState();
 const winter={id:'winter',name:'冬期菓子.pdf',kind:'sweets',month:'',validFrom:'2026-11',validTo:'2027-04',pdf:'winter-original',rows:[]};
 const first=rememberProductSourceTemplate(s,winter,'2026-11');
 assert.equal(rememberProductSourceTemplate(s,winter,'2026-12').id,first.id);
 assert.equal(s.supplierTemplates.length,1);
 assert.equal(supplierTemplateAvailable(first,'2027-04'),true);
 assert.equal(supplierTemplateAvailable(first,'2027-05'),false);
 const bread={...winter,id:'bread',kind:'bread',month:'2026-11',validFrom:null,validTo:null,pdf:'bread-original'};
 rememberProductSourceTemplate(s,bread,'2026-11');
 assert.equal(supplierTemplateAvailable(s.supplierTemplates[1],'2026-12'),false);
});
test('期限外の菓子用紙は選択状態が残っても発注計算を止め、対象月の用紙は使える',()=>{
 const s=state(),r=s.rounds[0];
 const winter={id:'winter',kind:'sweets',month:'',validFrom:'2026-11',validTo:'2027-04',pdf:'winter-original',rows:[]};
 const snapshot=structuredClone(s);
 assert.doesNotThrow(()=>planDispatch(s,r,winter,['cookie']));
 assert.throws(()=>planDispatch(s,{...r,date:'2027-05-14'},winter,['cookie']),/対象期間と納品月/);
 assert.deepEqual(s,snapshot);
});
test('用紙と異なる商品を選択状態から渡しても発注書へ混ぜない',()=>{
 const s=state(),r=s.rounds[0];
 const mismatch=planDispatch(s,r,template,['walnut-2','cookie']);
 assert.deepEqual(mismatch.lines.map(x=>x.id),['walnut-2']);
 assert.match(mismatch.issues.join(''),/商品と注文書の種類/);
 const sweets={...template,kind:'sweets',month:'',rows:[template.rows[1]]};
 const other=planDispatch(s,r,sweets,['cookie','walnut-2']);
 assert.deepEqual(other.lines.map(x=>x.id),['cookie']);
 assert.match(other.issues.join(''),/商品と注文書の種類/);
});
test('通常の初回発注は邪魔せず、期限超過・別締切・追加減数だけ受付未確認を示す',()=>{
 const s=state(),r=s.rounds[0],settings={sweetsDays:16,breadDays:9,supplierSweetsDays:14,supplierBreadDays:7};
 const initial=planDispatch(s,r,template,['walnut-2']);
 assert.deepEqual(dispatchCautions(r,settings,initial,'2026-11-20'),[]);
 assert.match(dispatchCautions(r,settings,initial,'2026-11-21').join(''),/パンの通常の仕入先期限.*受付可否/);
 assert.doesNotMatch(dispatchCautions(r,settings,initial,'2026-11-21').join(''),/焼き菓子/);
 const seasonal={...r,orderDeadlines:{exceptions:[{label:'季節限定',date:'2026-11-16'}]}};
 assert.match(dispatchCautions(seasonal,settings,initial,'2026-11-20').join(''),/自動判定できません/);
 recordDispatch(s,{id:'sent',roundId:r.id,lines:[{productId:'walnut-2',name:'くるみパン 2個入り',qty:2,orderedBefore:0}],pdf:'original',issues:[]});
 r.orders.b.quantities['walnut-2']=3;
 const added=planDispatch(s,r,template,['walnut-2']);
 assert.match(dispatchCautions(r,settings,added,'2026-11-20').join(''),/追加・減数・取消の受付条件は未確認/);
 assert.equal(s.supplierDispatches[0].acceptedAt,undefined);
});
test('11月と12月の通常締切・例外・曜日を納品日から算出',()=>{
  assert.deepEqual(defaultDeadlines('2026-11-27'),{sweets:'2026-11-11',bread:'2026-11-18',supplierSweets:'2026-11-13',supplierBread:'2026-11-20',exceptions:[]});
  assert.equal(defaultDeadlines('2026-12-11').sweets,'2026-11-25');
  assert.equal(defaultDeadlines('2026-12-11').supplierSweets,'2026-11-27');
  assert.equal(defaultDeadlines('2026-12-11').supplierBread,'2026-12-04');
  assert.equal(defaultDeadlines('2026-12-18').bread,'2026-12-09');
  assert.equal(defaultDeadlines('2026-12-18').supplierSweets,'2026-12-04');
  assert.equal(defaultDeadlines('2026-12-18').supplierBread,'2026-12-11');
  const r={date:'2026-12-18',orderDeadlines:{bread:'2026-12-07',breadLabel:'クリスマス商品以外の定番パン',exceptions:[{label:'クリスマス商品',date:'2026-12-02'}]}};
  assert.match(guideText([{date:'2026-12-11',orderDeadlines:{exceptions:[{label:'クリスマス商品',date:'2026-12-02'}]}},r]),/クリスマス商品　12\/2（水）[\s\S]*クリスマス商品以外の定番パン　12\/7（月）/);
  assert.equal(deadlines(r).sweets,'2026-12-02');
  assert.equal(defaultDeadlines('2027-01-08').sweets,'2026-12-23');
  assert.equal(defaultDeadlines('2027-01-08').supplierSweets,'2026-12-25');
  assert.equal(defaultDeadlines('2027-01-08').supplierBread,'2027-01-01');
  assert.equal(defaultDeadlines('2026-11-27',{sweetsDays:16,breadDays:9,supplierSweetsDays:12,supplierBreadDays:5}).supplierSweets,'2026-11-15');
  assert.equal(defaultDeadlines('2026-11-27',{sweetsDays:16,breadDays:9,supplierSweetsDays:12,supplierBreadDays:5}).supplierBread,'2026-11-22');
  assert.equal(deadlines({date:'2026-11-27',orderDeadlines:{supplier:'',supplierBread:'2026-11-19'}}).supplierSweets,'2026-11-13');
  assert.equal(deadlines({date:'2026-11-27',orderDeadlines:{supplier:'',supplierBread:'2026-11-19'}}).supplierBread,'2026-11-19');
  assert.equal(deadlines({date:'2026-11-27',orderDeadlines:{supplier:'2026-11-21'}}).supplierSweets,'2026-11-21');
});
test('セットとバラを混ぜても同じ注文欄へ二重に書かない',()=>{
  const s=state(),r=s.rounds[0];
  const plan=planDispatch(s,r,template,['walnut-1','walnut-2']);
  assert.deepEqual(plan.placements.map(x=>[x.productId,x.qty]),[['walnut-2',2]]);
  assert.match(plan.notes.join(''),/くるみパン 1個入り.*3注文単位/);
  assert.deepEqual(plan.issues,[]);
  const only=planDispatch(s,r,template,['walnut-1']);
  assert.deepEqual(only.placements.map(x=>x.packCorrection),['1個入り']);
});
test('送付前は発注済みにならず、送付原本・追加数量・減数了承を保持',()=>{
  const s=state(),r=s.rounds[0];
  const sweets={...template,id:'sweets',kind:'sweets',month:'',rows:[template.rows[1]]};
  const original=planDispatch(s,r,sweets,['cookie']);
  assert.equal(neededLines(s,r).find(x=>x.id==='cookie').qty,5);
  const sent={id:'sent1',roundId:r.id,templateId:sweets.id,templateName:sweets.name,sentAt:'2026-11-01T10:00:00Z',lines:original.lines.map(x=>({productId:x.id,name:x.name,qty:x.qty,orderedBefore:x.ordered})),pdf:'original',issues:[]};
  recordDispatch(s,sent);assert.throws(()=>recordDispatch(s,sent),/送付済み/);
  assert.throws(()=>recordDispatch(s,{...sent,id:'other-device'}),/別の発注書/);
  assert.equal(neededLines(s,r).find(x=>x.id==='cookie'),undefined);
  r.orders.b.quantities.cookie=7;
  const added=planDispatch(s,r,sweets,['cookie']);
  assert.equal(added.lines[0].qty,2);
  assert.match(added.notes.join(''),/先日注文.*5注文単位.*2注文単位.*合計7/);
  assert.equal(s.supplierDispatches[0].pdf,'original');
  r.orders.b.quantities.cookie=3;
  const less=planDispatch(s,r,sweets,['cookie']);
  assert.equal(less.lines[0].qty,-2);
  recordDispatch(s,{...sent,id:'less',lines:less.lines.map(x=>({productId:x.id,name:x.name,qty:x.qty,orderedBefore:x.ordered}))});
  assert.equal(neededLines(s,r).find(x=>x.id==='cookie').qty,-2);
  assert.match(planDispatch(s,r,sweets,['cookie']).issues.join(''),/回答を記録/);
  acceptDispatchCorrection(s,'less');
  assert.equal(neededLines(s,r).find(x=>x.id==='cookie'),undefined);
});
test('元のA4用紙を保持し、日本語と数量を含むPDFを小さく生成する',async()=>{
  const source=await PDFDocument.create();source.addPage([841.89,595.28]);
  const sheet={id:'synthetic',name:'隔離用紙.pdf',month:'2026-11',kind:'bread',pdf:toBase64(await source.save()),rows:[{id:'walnut',name:'くるみパン 2個',y:383,qtyX:315,kind:'bread-left',unitX:113,unitWidth:12,unitEnd:201}]};
  const s=state(),r=s.rounds[0],plan=planDispatch(s,r,sheet,['walnut-1']);
  const bytes=await renderSupplierPdf(sheet,plan,{customer:'おひさま保育園 父母の会',greeting:'いつもありがとうございます。'},r.date,{fontBytes:await fs.readFile('src/assets/fonts/NotoSansJP-Regular.ttf')});
  assert.ok(bytes.length<500000,`PDF ${bytes.length} bytes`);
  const result=await PDFDocument.load(bytes);assert.equal(result.getPageCount(),1);
  assert.equal(Math.round(result.getPages()[0].getWidth()),842);
});
test('菓子用紙では短い挨拶だけのために別紙を増やさず、長文は別紙に収める',async()=>{
 const source=await PDFDocument.create();source.addPage([841.89,595.28]);
 const sheet={id:'sweets-synthetic',name:'隔離用紙.pdf',month:'',kind:'sweets',pdf:toBase64(await source.save()),rows:[{id:'cookie-row',name:'F.T.エスプレッソクッキー',y:385,qtyX:503,kind:'sweets'}]};
 const s=state(),r=s.rounds[0],plan=planDispatch(s,r,sheet,['cookie']);
 const options={fontBytes:await fs.readFile('src/assets/fonts/NotoSansJP-Regular.ttf')};
 const short=await renderSupplierPdf(sheet,plan,{customer:'おひさま保育園 父母の会',addressee:'わっぱん ご担当者様',greeting:'いつもありがとうございます。'},r.date,options);
 assert.equal((await PDFDocument.load(short)).getPageCount(),1);
 const rendered=await getDocument({data:new Uint8Array(short)}).promise;
 const text=(await (await rendered.getPage(1)).getTextContent()).items.map(x=>x.str).join('');
 assert.match(text,/わっぱん ご担当者様/);
 const long=await renderSupplierPdf(sheet,plan,{customer:'おひさま保育園 父母の会',greeting:'いつもありがとうございます。'},r.date,{...options,notice:'追加の連絡事項です。'.repeat(100)});
 assert.equal((await PDFDocument.load(long)).getPageCount(),2);
});

test('確認済み旧新IDを一つの発注欄に集約し、個人注文と確定数量は不変',async()=>{
 const s=state(),r=s.rounds[0];
 r.products.push({id:'old',name:'りんごデニッシュ(涼)',price:180,category:'パン'},{id:'new',name:'りんごデニッシュ1個',price:210,category:'パン'});
 r.orders.b.quantities.old=1;r.orders.c={quantities:{new:2}};
 r.procurementGroups=[{name:'りんごデニッシュ',primaryId:'new',memberIds:['old','new'],evidence:'確認済み'}];
 const before=structuredClone(r.orders);
 const plan=planDispatch(s,r,{...template,rows:[{id:'apple',name:'りんごデニッシュ1個',y:180,qtyX:723}]},['new']);
 assert.deepEqual(plan.placements,[{productId:'new',rowId:'apple',qty:3,sliced:false}]);
 assert.deepEqual(plan.issues,[]);assert.deepEqual(r.orders,before);
});
test('通常とスライスを別欄に記入し、送付後の追加を区別する',()=>{
 const s=state(),r=s.rounds[0];r.products.push({id:'bread',name:'食パン（大）約620g',category:'パン',cutSupported:true});
 r.orders.b.quantities.bread=3;r.orders.b.cutQuantities={bread:1};
 const t={...template,rows:[{id:'bread-row',name:'食パン（大）約620g',kind:'bread-left',y:100,qtyX:315}]};
 const first=planDispatch(s,r,t,['bread']);
 assert.deepEqual(first.issues,[]);assert.deepEqual(first.placements.map(x=>[x.sliced,x.qty]),[[false,2],[true,1]]);
 recordDispatch(s,{id:'sent-cut',roundId:r.id,lines:first.lines.map(x=>({productId:x.id,qty:x.qty,slicedQty:x.slicedQty,orderedBefore:x.ordered,orderedCutBefore:x.orderedCut})),pdf:'snapshot',issues:[]});
 assert.ok(!neededLines(s,r).some(x=>x.id==='bread'));
 r.orders.b.quantities.bread=4;r.orders.b.cutQuantities.bread=2;
 assert.deepEqual(planDispatch(s,r,t,['bread']).placements.map(x=>[x.sliced,x.qty]),[[true,1]]);
 r.orders.b.quantities.bread=3;r.orders.b.cutQuantities.bread=2;
 assert.match(planDispatch(s,r,t,['bread']).issues.join(''),/逆方向/);
});
test('別の単位・数量は誤った用紙欄に記入しない',()=>{
 const s=state(),r=s.rounds[0];r.products.push({id:'st',name:'スティック4本',category:'パン'});r.orders.b.quantities.st=1;
 const p=planDispatch(s,r,{...template,rows:[{id:'other',name:'スティック5本',y:100,qtyX:315}]},['st']);
 assert.equal(p.placements.length,0);assert.match(p.notes.join(''),/4本入り/);
});
test('定型文と今回だけの連絡・履歴は別で、過去の送付済み記録を変えない',async()=>{
 const {composeSupplierMessage,saveSupplierPreset,removeSupplierPreset,supplierNoticeHistory}=await import('../src/supplier-order.js');
 const s=state();s.supplierDispatches=[{id:'old',roundId:'nov',status:'sent',notice:'前回だけの文章',templateName:'パン',sentAt:'2026-11-01'}];
 const old=structuredClone(s.supplierDispatches);
 saveSupplierPreset(s,{id:'p',label:'挨拶',text:'こんにちは'});saveSupplierPreset(s,{id:'p',label:'挨拶',text:'ありがとうございます'});
 assert.equal(composeSupplierMessage('ありがとうございます',['商品を1注文単位'], 'ありがとうございます\n今回だけ'),'ありがとうございます\n商品を1注文単位\n今回だけ');
 assert.equal(supplierNoticeHistory(s,'前回')[0].text,'前回だけの文章');assert.equal(supplierNoticeHistory(s,'不一致').length,0);
 removeSupplierPreset(s,'p');assert.deepEqual(s.supplierDispatches,old);assert.equal(s.supplierMessagePresets.length,0);
});
test('通信欄は長文も追加ページで欠落なく保持する',async()=>{
 const source=await PDFDocument.create();source.addPage([841.89,595.28]);const t={...template,pdf:toBase64(await source.save()),rows:[{id:'walnut',name:'くるみパン 2個',y:383,qtyX:315,kind:'bread-left'}]};
 const s=state(),r=s.rounds[0],p=planDispatch(s,r,t,['walnut-2']);
 const notice=Array.from({length:70},(_,i)=>`検証文${i+1}`).join('\n');
 const bytes=await renderSupplierPdf(t,p,{customer:'検証',greeting:'挨拶'},r.date,{fontBytes:await fs.readFile('src/assets/fonts/NotoSansJP-Regular.ttf'),notice});
 const pdf=await getDocument({data:new Uint8Array(bytes)}).promise;assert.equal(pdf.numPages,4);
 const last=(await (await pdf.getPage(4)).getTextContent()).items.map(x=>x.str).join('');assert.match(last,/検証文70/);
});

test('通信欄は原本の脚注・連絡先と重ならない幅で判定する',async()=>{
 const source=await PDFDocument.create();source.addPage([841.89,595.28]);
 const pdf=toBase64(await source.save());
 const options={fontBytes:await fs.readFile('src/assets/fonts/NotoSansJP-Regular.ttf')};
 const date='2026-11-27',plan={issues:[],placements:[],notes:[]};
 const bread={...template,kind:'bread',pdf,rows:[]};
 const sweets={...bread,kind:'sweets'};
 const check=async(t,n,pages)=>{
   const greeting='連'.repeat(n);
   const bytes=await renderSupplierPdf(t,plan,{customer:'検証',greeting},date,options);
   const doc=await getDocument({data:new Uint8Array(bytes)}).promise;
   assert.equal(doc.numPages,pages);
   const extracted=(await (await doc.getPage(pages)).getTextContent()).items.map(x=>x.str).join('');
   assert.ok(extracted.includes(greeting));
 };
 await check(bread,30,1);
 await check(bread,34,2);
 await check(sweets,38,1);
 await check(sweets,42,2);
});
