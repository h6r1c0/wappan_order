import test from 'node:test';
import assert from 'node:assert/strict';
import {dismissPendingImport} from '../src/batch-import.js';

test('納品済みの注文回でも、指定した保留行だけ取り下げる',()=>{
  const s={rounds:[{id:'old',status:'納品済み',orders:{a:{quantities:{p:1}}},pendingImports:[{id:'one',raw:'不要'}, {id:'two',raw:'確認中'}]}]};
  dismissPendingImport(s,'old','one');
  assert.deepEqual(s.rounds[0].pendingImports,[{id:'two',raw:'確認中'}]);
  assert.equal(s.rounds[0].orders.a.quantities.p,1);
  assert.throws(()=>dismissPendingImport(s,'old','one'),/見つかりません/);
});
