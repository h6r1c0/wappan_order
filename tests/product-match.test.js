import test from 'node:test';
import assert from 'node:assert/strict';
import {matchedProduct} from '../src/product-match.js';

test('確認済みの旧表記を再取込しても同じ商品IDを使い、異なる販売単位は統合しない',()=>{
  const linked={id:'same',name:'架空ドーナツ2本',sourceName:'架空ドーナツ2本',active:true,
    verifiedImportNames:['架空ドーナツ 2個入り']};
  const retired={id:'imported',name:'架空ドーナツ2本',retiredDuplicate:true};
  assert.equal(matchedProduct([linked,retired],'架空ドーナツ2本'),linked);
  assert.equal(matchedProduct([linked,retired],'架空ドーナツ 2個入り'),linked);
  assert.equal(matchedProduct([linked,retired],'架空ドーナツ3個入り'),null);
  assert.equal(matchedProduct([{...linked,verifiedImportNames:[]},retired],'架空ドーナツ 2個入り'),null);
  const competing={id:'other',name:'架空ドーナツ 2個入り',active:true};
  assert.equal(matchedProduct([linked,competing],'架空ドーナツ 2個入り'),null);
});
