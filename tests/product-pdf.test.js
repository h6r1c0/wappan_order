import test from 'node:test';
import assert from 'node:assert/strict';
import {productsFromPdfItems} from '../src/product-pdf.js';

test('PDF product reading selects tax-inclusive columns and preserves pack sizes',()=>{
  const items=[{str:'わっぱん注文書',x:63,y:63},{str:'2026年11月お届け分',x:160,y:63},
    {str:'商品名',x:105,y:80},{str:'税込',x:281,y:80},{str:'税込',x:342,y:159},{str:'商品名',x:473,y:80},{str:'税込',x:679,y:80}];
  for(let n=0;n<11;n++){
    const y=96+n*16;
    items.push({str:`パン${n} 2個`,x:64,y},{str:'390',x:255,y},{str:'421',x:y<159?281:342,y});
  }
  items.push({str:'432',x:350,y:96});
  const result=productsFromPdfItems(items);
  assert.equal(result.format,'bread');
  assert.equal(result.products.length,12);
  assert.deepEqual(result.products.slice(0,2).map(p=>[p.name,p.gross]),[['パン0 2個',421],['パン0 2個【スライス】',432]]);
  assert.equal(result.products.at(-1).gross,421);
});

test('PDF product reading rejects unknown layouts and incomplete extraction',()=>{
  assert.throws(()=>productsFromPdfItems([{str:'請求書',x:0,y:0}]),/判定できません/);
  assert.throws(()=>productsFromPdfItems([{str:'わっぱん注文書2026年11月お届け分',x:0,y:0}]),/列位置が異なります/);
});
