import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkLedger,checkRequest,checkHandoff,parseLedger} from '../scripts/check-request-ledger.mjs';
const currentLedger=readFileSync(new URL('../docs/REQUEST_LEDGER.md',import.meta.url),'utf8');
const request=JSON.parse(readFileSync(new URL('../docs/requests/issue-25.json',import.meta.url),'utf8'));
const report=readFileSync(new URL('../docs/requests/issue-25-result.md',import.meta.url),'utf8');
const ledger=currentLedger.split('\n').map(line=>{
 if(!/^\| WAP-\d{4} \|/.test(line))return line;
 const row=parseLedger(line)[0],snapshot=request.targets.find(x=>x.id===row[0]);
 if(snapshot){row[1]=snapshot.intent;row[3]=snapshot.acceptance;}
 return '| '+row.join(' | ')+' |';
}).join('\n');
const copy=()=>structuredClone(request);
test('保存された実要望67件と依頼・完了記録が一致する',()=>{
 assert.ok(parseLedger(currentLedger).length>=67);
 assert.deepEqual(checkLedger(currentLedger),[]);
 assert.deepEqual(checkLedger(ledger),[]);assert.deepEqual(checkRequest(request,ledger),[]);assert.deepEqual(checkHandoff(report,request,ledger),[]);
});
test('PRからIDと対応行が同時に消えても元の依頼から欠落を検出する',()=>{
 const broken=report.replace('WAP-0002, ','').split('\n').filter(x=>!x.startsWith('| WAP-0002 |')).join('\n');
 assert.match(checkHandoff(broken,request,ledger).join('\n'),/WAP-0002: 元の依頼から対象IDが欠落/);
});
test('元の意図・受入条件が依頼から消えたら失敗する',()=>{
 for(const field of ['intent','acceptance']){const r=copy();delete r.targets[0][field];assert.match(checkRequest(r,ledger).join('\n'),/受入条件の欠落/);}
});
test('台帳への固定参照は全文複写なしで受入条件を検証し、変更や欠落を検出する',()=>{
 const pinned=JSON.parse(readFileSync(new URL('../docs/requests/nov6-common-recovery-20261106.json',import.meta.url),'utf8'));
 assert.deepEqual(checkRequest(pinned,currentLedger),[]);
 const missing=structuredClone(pinned);delete missing.targets[0].ledgerDigest;
 assert.match(checkRequest(missing,currentLedger).join('\n'),/受入条件の欠落/);
 const row=parseLedger(currentLedger).find(x=>x[0]===pinned.targets[0].id);
 assert.match(checkRequest(pinned,currentLedger.replace(row[3],row[3]+'追記')).join('\n'),/受入条件の欠落/);
});
test('未知ID・重複ID・結果欠落・対象外行を検出する',()=>{
 assert.match(checkHandoff(report.replace('対象ID: WAP-0001,','対象ID: WAP-9999,'),request,ledger).join('\n'),/元の依頼にない対象ID/);
 assert.match(checkHandoff(report.replace('対象ID: WAP-0001,','対象ID: WAP-0001, WAP-0001,'),request,ledger).join('\n'),/重複/);
 assert.match(checkHandoff(report.replace(/^\| WAP-0001 \|.*\n/m,''),request,ledger).join('\n'),/対応結果行/);
 assert.match(checkHandoff(report+'\n| WAP-9999 | 未完了 | 残作業あり | 未確認 |',request,ledger).join('\n'),/対象外の対応行/);
});
test('自己申告の対象外と二重の対象ID行で検査を回避できない',()=>{
 assert.notDeepEqual(checkHandoff(report.replace(/^対象ID:.*$/m,'対象ID: 対象外（文書のみ）'),request,ledger),[]);
 assert.match(checkHandoff(report+'\n対象ID: WAP-0001',request,ledger).join('\n'),/ちょうど1行/);
});
test('部分完了の残作業、実機の誤合格、空欄を検査する',()=>{
 assert.match(checkHandoff(report.replace(/\| WAP-0054 \|[^\n]+/,'| WAP-0054 | 部分完了 | テスト成功 | 対象外 |'),request,ledger).join('\n'),/残作業/);
 assert.match(checkHandoff(report.replace(/(\| WAP-0001 \|[^\n]+\| )未確認 \|/,'$1確認済み |'),request,ledger).join('\n'),/台帳にない実機合格/);
 assert.match(checkHandoff(report.replace(/\| WAP-0001 \|[^\n]+/,'| WAP-0001 | 台帳へ回収 | | 未確認 |'),request,ledger).join('\n'),/未記入/);
});
test('既存ID削除・原意の履歴なし上書きを防ぎ、訂正履歴の保持を許容する',()=>{
 assert.match(checkLedger(ledger.replace(/^\| WAP-0010 \|.*\n/m,''),ledger).join('\n'),/既存IDを削除/);
 const original=parseLedger(ledger).find(x=>x[0]==='WAP-0010')[1];
 const changed=ledger.replace(original,'訂正後の新しい意図');
 assert.match(checkLedger(changed,ledger).join('\n'),/旧意図/);
 assert.deepEqual(checkLedger(changed+'\nWAP-0010 訂正前：'+original,ledger),[]);
});
test('対象外は理由と継続先を必須にする',()=>{
 const r=copy();r.targets=r.targets.filter(x=>x.id!=='WAP-0002');r.deferred=[{id:'WAP-0002'}];assert.notDeepEqual(checkRequest(r,ledger),[]);
 r.deferred[0]={id:'WAP-0002',reason:'今回台帳のみ',next:'同じ台帳で実機確認待ち'};assert.deepEqual(checkRequest(r,ledger),[]);
});
test('再指摘で関連する既存要望IDを残し、存在しないIDや根拠なしを拒否する',()=>{
 const r=JSON.parse(readFileSync(new URL('../docs/requests/collection-cash-view-20261211.json',import.meta.url),'utf8'));
 assert.deepEqual(checkRequest(r,currentLedger),[]);
 const missing=structuredClone(r);missing.related[0].id='WAP-9999';
 assert.match(checkRequest(missing,currentLedger).join('\n'),/関連ID/);
 const unclear=structuredClone(r);unclear.related[0].reason='';
 assert.match(checkRequest(unclear,currentLedger).join('\n'),/関連ID/);
});
test('訂正・撤回で欠番があっても既存IDを振り直さない',()=>{
 const gapped=ledger.replace(/^\| WAP-0010 \|.*\n/m,'');assert.deepEqual(checkLedger(gapped),[]);
});

test('Markdown末尾のパイプを省略しても実機欄と7列を失わない',()=>{
 const without=ledger.replace(/ \|$/gm,'');
 assert.deepEqual(parseLedger(without),parseLedger(ledger));
 assert.deepEqual(checkLedger(without),[]);
});
test('過去の5件の原意・受入条件を現行の追記でも保持する',()=>{
 const active=JSON.parse(readFileSync(new URL('../docs/requests/allocation-pencil-20261101.json',import.meta.url),'utf8'));
 assert.deepEqual(active.targets.map(x=>x.id),['WAP-0002','WAP-0004','WAP-0005','WAP-0006','WAP-0043']);
 for(const target of active.targets){
  const row=parseLedger(currentLedger).find(x=>x[0]===target.id);
  assert.ok(row?.[1].includes(target.intent),target.id+' の原意');
  assert.ok(row?.[3].includes(target.acceptance),target.id+' の受入条件');
 }
});
