import React, { useEffect, useLayoutEffect, useState, useRef, createContext, useContext } from "react";
import { normalize, yen } from "./domain";
import {kana,buyerReading,buyerCompare} from './buyer-order.js';
import {productDisplayName,productSearchText,productChoiceName} from './product-names.js';
export {buyerReading,buyerCompare} from './buyer-order.js';

const breadCategoryIcon = new URL(
  "../wappan_icon_category_bread_final.png",
  import.meta.url,
).href;
const bakedCategoryIcon = new URL(
  "../wappan_icon_category_gingerbread_final.png",
  import.meta.url,
).href;

export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);
export function Button({
  children,
  secondary = false,
  danger = false,
  className = "",
  ...props
}) {
  return (
    <button
      className={`button ${secondary ? "secondary" : ""} ${danger ? "danger" : ""} ${className}`}
      type="button"
      {...props}
    >
      {children}
    </button>
  );
}
export function Field({ label, children, ...props }) {
  return (
    <label className={`field ${props.type === 'search' ? 'search-field' : ''}`}>
      <span>{label}</span>
      {children || <input {...props} />}
    </label>
  );
}
export function Money({
  label,
  value,
  onChange,
  required = false,
  signed = false,
  unit = "円",
}) {
  return (
    <Field label={label}>
      <span className="money-input"><input
        aria-label={label}
        inputMode="numeric"
        type="number"
        min={signed ? undefined : 0}
        step="1"
        value={value ?? ""}
        required={required}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) =>
          onChange(e.target.value === "" ? null : Number(e.target.value))
        }
      />{unit && <span aria-hidden="true">{unit}</span>}</span>
    </Field>
  );
}
export function Check({ label, checked, onChange }) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={!!checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}
export function Empty({ children }) {
  return <p className="empty">{children}</p>;
}
export function Cat({ category }) {
  const cookie = category === "焼き菓子";
  return (
    <img
      alt=""
      aria-hidden="true"
      className="cat"
      src={cookie ? bakedCategoryIcon : breadCategoryIcon}
    />
  );
}
export function Tag({ children, status = '' }) {
  return <span className={`tag ${status ? `tag-${status}` : ''}`}>{children}</span>;
}
let openModalCount = 0;
let lockedPageScroll = 0;
let savedBodyStyle = null;
function lockPageScroll() {
  if (openModalCount === 0) {
    lockedPageScroll = window.scrollY;
    savedBodyStyle = {
      position: document.body.style.position,
      top: document.body.style.top,
      left: document.body.style.left,
      right: document.body.style.right,
      width: document.body.style.width,
      overflow: document.body.style.overflow,
    };
    Object.assign(document.body.style, {
      position: "fixed",
      top: `-${lockedPageScroll}px`,
      left: "0",
      right: "0",
      width: "100%",
      overflow: "hidden",
    });
    document.documentElement.classList.add("modal-open");
  }
  openModalCount += 1;
  return () => {
    openModalCount = Math.max(0, openModalCount - 1);
    if (openModalCount !== 0 || !savedBodyStyle) return;
    Object.assign(document.body.style, savedBodyStyle);
    document.documentElement.classList.remove("modal-open");
    const restoreTo = lockedPageScroll;
    savedBodyStyle = null;
    window.scrollTo(0, restoreTo);
  };
}
export function Modal({ title, children, onClose, closeMessage="未保存の入力を破棄して閉じますか？" }) {
  const [dirty, setDirty] = useState(false);
  useLayoutEffect(() => lockPageScroll(), []);
  const close = () => {
    if (!dirty || confirm(closeMessage)) onClose();
  };
  return (
    <div
      className="overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="modal"
        onChangeCapture={() => setDirty(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
      >
        <div className="section-head">
          <h2>{title}</h2>
          <Button secondary onClick={close}>
            閉じる
          </Button>
        </div>
        {children}
      </section>
    </div>
  );
}
export function Qty({ value = 0, onChange, label = "数量", min=0, max=100000000 }) {
  const [direct, setDirect] = useState(false);
  const amount = Number(value) || 0;
  const bounded = n => onChange(Math.max(min,Math.min(max,Math.floor(Number(n)||0))));
  return (
    <div className="qty">
      <button type="button" aria-label={`${label}を減らす`} disabled={amount <= min}
        onClick={() => bounded(amount - 1)}>−</button>
      <button type="button" className="qty-value" aria-label={`${label} ${amount}、直接入力する`}
        aria-expanded={direct} onClick={() => setDirect(!direct)}>{amount}</button>
      <button type="button" aria-label={`${label}を増やす`} disabled={amount >= max} onClick={() => bounded(amount + 1)}>＋</button>
      {direct && (
        <input
          aria-label={`${label} 直接入力`}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step="1"
          value={amount}
          onChange={(e) => bounded(e.target.value)}
        />
      )}
    </div>
  );
}
export function ProductQuantityEditor({
  products,
  quantities,
  onChange,
  priceLabel = (product) => yen(product.price),
  emptyMessage = "この回の商品がありません。",
  startCollapsed = false,
  secondaryLabel = null,
  cutQuantities = null,
  onCutChange = null,
  cutFees = {},
  onCutFeeChange = null,
  priceHeading = null,
}) {
  const [query, setQuery] = useState("");
  const [openCategory, setOpenCategory] = useState(null);
  const ordered = products.filter(p => (quantities[p.id] || 0) > 0);
  const categories = [...new Set(products.filter(p => !(quantities[p.id] > 0)).map(p => p.section || p.category || 'その他'))];
  const row = (product) => (
    <div className="product-entry" key={product.id}><div className="product-row">
      <span className="grow">
        {productChoiceName(product)}
        {priceLabel(product) && <small>{priceLabel(product)}</small>}
        {secondaryLabel?.(product) && <small className="quantity-reference">{secondaryLabel(product)}</small>}
      </span>
      <Qty
        label={`${product.name} 数量`}
        value={quantities[product.id] || 0}
        onChange={(quantity) =>
          onChange({ ...quantities, [product.id]: quantity })
        }
      />
    </div></div>
  );
  if (!products.length) return <Empty>{emptyMessage}</Empty>;
  return (
    <>
      {priceHeading && <small className="list-unit-heading">{priceHeading}</small>}
      {ordered.length > 0 && <div className="ordered-products"><strong>注文済み</strong>{ordered.map(row)}</div>}
      <details className="product-add" open={Boolean(query) || openCategory !== null}>
      <summary>商品を追加</summary>
      <Field
        placeholder="商品名を検索（例：食パン）"
        label="商品名を検索"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {query.trim() ? products.filter(p => !(quantities[p.id] > 0) && normalize(productSearchText(p)).includes(normalize(query))).map(row) :
        categories.map(label => <div key={label} className="product-category"><button type="button" className="text-action" aria-expanded={openCategory === label} onClick={()=>setOpenCategory(openCategory===label?null:label)}>{label} {openCategory===label?'⌄':'›'}</button>{openCategory===label&&products.filter(p=>!(quantities[p.id]>0)&&(p.section||p.category||'その他')===label).map(row)}</div>)}
      </details>
    </>
  );
}
export function Summary({ label, value, note }) {
  return (
    <div className="summary">
      <span>{label}</span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  );
}
const kanaGroups = [['あ','あいうえお'],['か','かきくけこがぎぐげご'],['さ','さしすせそざじずぜぞ'],['た','たちつてとだぢづでど'],['な','なにぬねの'],['は','はひふへほばびぶべぼぱぴぷぺぽ'],['ま','まみむめも'],['や','やゆよ'],['ら','らりるれろ'],['わ','わをん']];
const buyerGroup = b => kanaGroups.find(([,letters])=>letters.includes(buyerReading(b)[0]||'!'))?.[0] || 'その他';
export function BuyerPicker({
  value,
  onChange,
  allowAdd = true,
  includeTest = false,
  suggestedName = "",
  initialAddOpen = true,
}) {
  const { state, save } = useApp();
  const [query, setQuery] = useState("");
  const candidates=state.buyers.filter(b=>b.id===value||(b.testOnly?includeTest:b.active));
  const [group,setGroup] = useState(() => {
    const selected=candidates.find(b=>b.id===value);
    if(selected)return buyerGroup(selected);
    return candidates.some(b=>buyerGroup(b)==='あ') ? 'あ' : buyerGroup(candidates.slice().sort(buyerCompare)[0]||{name:''});
  });
  const [name, setName] = useState(suggestedName);
  const [reading, setReading] = useState(() => /^[ぁ-ゖァ-ヺー\s]+$/u.test(suggestedName) ? kana(suggestedName) : '');
  const [adding, setAdding] = useState(!!suggestedName && initialAddOpen);
  const [separatePerson,setSeparatePerson] = useState(false);
  const imeReading=useRef({value:'',reading:'',eligible:false});
  useEffect(() => {
    if (!suggestedName) return;
    setName(suggestedName);
    if (/^[ぁ-ゖァ-ヺー\s]+$/u.test(suggestedName)) setReading(kana(suggestedName));
    if(initialAddOpen)setAdding(true);
  }, [suggestedName,initialAddOpen]);
  const suggestedKey = normalize(name);
  const exact = suggestedKey ? state.buyers.filter(b=>normalize(b.name)===suggestedKey) : [];
  const similar = suggestedKey
    ? state.buyers.filter((buyer) => {
        const key = normalize(buyer.name);
        return (
          key !== suggestedKey &&
          (key.includes(suggestedKey) ||
            suggestedKey.includes(key) ||
            (suggestedKey.length > 1 && key.slice(0, 2) === suggestedKey.slice(0, 2)))
        );
      }).slice(0, 4)
    : [];
  return (
    <>
      <div className="buyer-search-add"><Field label="名前を検索" type="search" placeholder="名前を検索" value={query} onChange={e => {setQuery(e.target.value);if(!e.target.value)imeReading.current={value:'',reading:'',eligible:false};}}
        onCompositionStart={e=>{imeReading.current={value:'',reading:'',eligible:!e.currentTarget.value.trim()};}}
        onCompositionUpdate={e=>{const candidate=kana(e.data||'');if(imeReading.current.eligible&&/^[ぁ-ゖー]+$/u.test(candidate))imeReading.current={...imeReading.current,reading:candidate};}}
        onCompositionEnd={e=>{imeReading.current={...imeReading.current,value:imeReading.current.eligible?e.currentTarget.value:''};}} />
        {allowAdd && <button type="button" className="text-action" onClick={() => {if (!adding) {const candidate=query.trim();setName(candidate || suggestedName);setReading(/^[ぁ-ゖァ-ヺー\s]+$/u.test(candidate) ? kana(candidate) : imeReading.current.value===candidate?imeReading.current.reading:'');setSeparatePerson(false);}setAdding(!adding);}}>＋ 追加</button>}
      </div>
      {!query && <div className="buyer-index" role="group" aria-label="購入者の五十音索引">
        {[...kanaGroups.map(([name])=>name),'その他','すべて'].map(name=><button type="button" key={name}
          className={group===name?'selected':''} aria-pressed={group===name} onClick={()=>setGroup(name)}>{name}</button>)}
      </div>}
      {allowAdd && (
        <>
          {adding && (
            <div className="buyer-add">
              <h3>新しい購入者</h3>
              {suggestedName && <p className="notice compact-notice">LINEから読み取った名前です。確認・修正してから追加してください。</p>}
              {exact.length > 0 && <div className="similar-buyers"><span>同じ名前の登録があります</span>
                {exact.map(b=><Button secondary key={b.id} onClick={()=>{onChange(b.id,b);setAdding(false);}}>{b.name}を選ぶ{b.testOnly?'（テスト）':''}</Button>)}
                <label><input type="checkbox" checked={separatePerson} onChange={e=>setSeparatePerson(e.target.checked)}/> 同姓同名の別人として登録</label>
              </div>}
              {similar.length > 0 && (
                <div className="similar-buyers">
                  <span>似た登録名があります</span>
                  {similar.map((buyer) => (
                    <Button secondary key={buyer.id} onClick={() => onChange(buyer.id)}>
                      {buyer.name}を選ぶ
                    </Button>
                  ))}
                </div>
              )}
              <div className="inline">
                <Field
                  label="氏名"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Field label="よみがな" value={reading} onChange={e => setReading(e.target.value)} />
                <Button
                  disabled={!name.trim() || !reading.trim() || (exact.length>0&&!separatePerson)}
                  onClick={async () => {
                    const clean = name.trim();
                    const existing = state.buyers.find(
                      (buyer) => normalize(buyer.name) === normalize(clean),
                    );
                    if (existing && !separatePerson) {
                      return;
                    }
                    const id = crypto.randomUUID();
                    const buyer = { id, name: clean, kana: reading.trim(), active: true, fixed: [], ...(existing?{sameNameConfirmed:true}:{}) };
                    if (
                      await save(
                        (s) => s.buyers.push(buyer),
                        "購入者を追加",
                      )
                    ) {
                      setName("");
                      setReading("");
                      setSeparatePerson(false);
                      setAdding(false);
                      onChange(id, buyer);
                    }
                  }}
                >
                  保存
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <div className="buyer-grid">
        {state.buyers
          .filter((b) => b.id === value || (b.testOnly ? includeTest : b.active))
          .filter(b => (query || group==='すべて' || buyerGroup(b)===group) && (normalize(b.name).includes(normalize(query)) || normalize(buyerReading(b)).includes(normalize(kana(query)))))
          .sort(buyerCompare)
          .map((b) => (
            <button
              type="button"
              className={`buyer ${value === b.id ? "selected" : ""}`}
              key={b.id}
              onClick={() => onChange(b.id)}
            >
              <span>{b.name}</span>
            </button>
          ))}
      </div>
    </>
  );
}
export function CollectionList({ rows }) {
  return rows.length ? (
    <div className="stack">
      {rows.map((row) => (
        <details className="card" key={row.id}>
          <summary className="collection-person">
            <span>{row.name}</span>
            <strong>{yen(row.total)}</strong>
          </summary>
          <details className="collection-breakdown"><summary>種類別を見る</summary>
            {Object.entries(row.categories || {}).filter(([, amount]) => amount > 0)
              .map(([name, amount]) => <p key={name}>{name} {yen(amount)}</p>)}
          </details>
          <details className="collection-breakdown"><summary>内訳を見る</summary>
            <p>個人注文 {yen(row.normal)} ／ 販売用から追加 {yen(row.onsite)}</p>
            {row.lines.map((l, i) => (
              <div className="line" key={i}><span>{l.description}</span><b>{yen(l.amount)}</b></div>
            ))}
          </details>
        </details>
      ))}
    </div>
  ) : (
    <Empty>この範囲の個人請求はありません。</Empty>
  );
}
export async function copyText(text) {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
  } else
    throw Error(
      "コピーできません。表示された文章を選択してコピーしてください。",
    );
}
