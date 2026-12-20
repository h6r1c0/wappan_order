import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';

const compact = value => String(value).normalize('NFKC').replace(/[\s　]/g, '');
const integer = value => /^\d{2,4}$/.test(value) ? Number(value) : null;

// The supplier distributes both workbooks and PDF exports. Use the printed
// column positions so a tax-exclusive price can never become the sale price.
export function productsFromPdfItems(items) {
  const text = compact(items.map(item => item.str).join(''));
  const format = /わっぱん注文書20\d\d年\d{1,2}月お届け分/.test(text) ? 'bread'
    : /わっぱん20\d\d年(?:夏期|冬期).*定番菓子のご案内/.test(text) ? 'sweets' : 'unknown';
  if (format === 'unknown') throw Error('わっぱんの商品表として判定できません。元の注文書を選んでください');
  const heads = format === 'bread' ? [[105,80,'商品名'],[281,80,'税込'],[342,159,'税込'],[473,80,'商品名'],[679,80,'税込']]
    : [[136,212,'商品名'],[418,212,'税込価格']];
  if (!heads.every(([x,y,label])=>items.some(i=>i.str===label&&Math.abs(i.x-x)<7&&Math.abs(i.y-y)<4)))
    throw Error('商品表の列位置が異なります。価格を誤読しないよう、この用紙の取込は停止しました');
  const near = (y, low, high) => items.filter(i => Math.abs(i.y - y) < 2.5 && i.x >= low && i.x < high).sort((a,b) => a.x-b.x);
  const rows = [];
  const priceRanges = format === 'bread' ? [[60,203,275,365],[430,570,673,700]] : [[75,280,420,455]];
  for (const [nameStart,nameEnd,priceStart,priceEnd] of priceRanges) {
    const prices = items.filter(i => i.x >= priceStart && i.x < priceEnd && integer(i.str) != null);
    for (const p of prices) {
      if (format === 'bread' && (p.y < 90 || p.y > 520)) continue;
      if (format === 'bread' && nameStart === 60 && (p.y < 159 ? Math.abs(p.x-281)>5 : Math.abs(p.x-342)>5)) continue;
      if (format === 'sweets' && (p.y < 220 || p.y > 510)) continue;
      const bits = near(p.y, nameStart, nameEnd).filter(i => nameStart !== 60 || i.x < 201 || i.x < 203 && /^[個本枚]$/.test(i.str));
      const name = bits.map(i => i.str).join('').trim();
      if (!name || /商品名|内容量|税込/.test(name)) continue;
      rows.push({name, gross: integer(p.str), row: Math.round(p.y), column: nameStart, category: format === 'sweets' || nameStart === 430 && /クッキー|スコーン|シフォン/.test(name) ? '焼き菓子' : 'パン', lifecycle: format === 'bread' && p.y > 340 && nameStart === 430 ? 'once' : 'staple'});
      if (format === 'bread' && nameStart === 60 && p.y < 159) {
        const sliced = near(p.y, 340, 370).find(i => integer(i.str) != null);
        if (sliced) rows.push({...rows[rows.length-1], name: `${name}【スライス】`, gross: integer(sliced.str), variant: 1});
      }
    }
  }
  rows.sort((a,b) => a.column-b.column || a.row-b.row || (a.variant||0)-(b.variant||0));
  if (rows.length < 10 || rows.some(x => !x.name || x.gross == null)) throw Error('商品名と税込価格を十分に読み取れません。別の用紙を確認してください');
  return {format, label: format === 'bread' ? '月次パン注文書PDF' : '定番焼き菓子注文書PDF', products: rows, warnings: []};
}

export async function readProductPdf(bytes,{cMapUrl}={}) {
  if (bytes.byteLength > 10 * 1024 * 1024) throw Error('10MB以下の注文書を選んでください');
  GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href;
  const pdf = await getDocument({data: new Uint8Array(bytes), cMapUrl:cMapUrl || `${import.meta.env?.BASE_URL || '/'}cmaps/`, cMapPacked: true}).promise;
  if (pdf.numPages !== 1) throw Error('商品表PDFは1ページずつ選んでください');
  const page = await pdf.getPage(1);
  const view = page.getViewport({scale:1}),height=view.height;
  if (Math.abs(view.width-841.89)>5 || Math.abs(height-595.28)>5) throw Error('商品表PDFの用紙寸法が異なります。内容を確認してください');
  const items = (await page.getTextContent()).items.filter(i => i.str.trim()).map(i => ({str:i.str.trim(),x:i.transform[4],y:height-i.transform[5]}));
  return [{name:'商品表PDF',rows:[],sourceFormat:'pdf',analysis:productsFromPdfItems(items)}];
}
