// Product IDs and order snapshots remain the accounting identity. This label is
// only for current screens; the supplier spelling is kept in sourceName.
export function productDisplayName(name = '') {
  const source = String(name).replace(/【(?:(\d+個)・)?\d+月\d+日資料】/gu,(_,pack)=>pack?` ${pack}`:'')
    .replace(/[\s\u3000]+/gu, ' ').trim();
  const packed = source.replace(/[・･]\s*(\d+)個入り/gu, ' $1個').replace(/(\d+)個入り/gu, '$1個');
  // Both pack sizes exist for these families, so even the single pack needs a size.
  if (/^(?:くるみパン|(?:リーン)?(?:天然酵母)?(?:ちび)?ハイジの白パン) 1個$/u.test(packed)) return packed;
  return packed.replace(/ 1個(?=\s*[,、､]\s*約\d|$)/u, '')
    .replace(/\s+([,、､])/gu, '$1').trim();
}

export function productSearchText(product) {
  return [productDisplayName(product.name), product.sourceName || '', product.name, ...(product.verifiedImportNames||[])].join(' ');
}

export function productImportIdentity(name) {
  return productDisplayName(name).replace(/^ミルクスティックパン$/u, 'ミルクスティック');
}

// A confirmed distinction, not a fuzzy similarity rule. Do not collapse the
// supplier's sausage roll into the separately sold sausage bread.
export function knownDistinctProducts(a,b){
  const kind=p=>[p?.name,p?.sourceName].filter(Boolean).map(n=>String(n).normalize('NFKC'))
    .find(n=>/^ソーセージ(?:ロール|パン)/u.test(n))?.match(/^ソーセージ(ロール|パン)/u)?.[1];
  const left=kind(a),right=kind(b);
  return !!left&&!!right&&left!==right;
}
// Only the verified temporary note of this product is removed, for selection
// labels. Supplier names/identity and historical accounting names are untouched.
export function productChoiceName(p){
  const raw=String(p?.name||'');
  if(/^ソーセージパン[\s　]*[（(]リニューアル[）)][\s　]*1個$/u.test(raw))return 'ソーセージパン 1個';
  return productDisplayName(raw);
}
