const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
const yen=n=>n==null?'価格確認中':n.toLocaleString('ja-JP')+'円';
const message=s=>$('message').textContent=s;
async function api(path,body,token=''){
 const res=await fetch(path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const json=await res.json();if(!res.ok){const e=Error(json.error||'通信を確認してください');e.definitive=res.status===409||res.status===403;throw e;}return json;
}
if(document.body.dataset.mode==='buyer')initBuyer().catch(e=>message(e.message));
else initStaff();
async function initBuyer(){
 let c=await api('/api/catalog'),key='wappan-demo:'+c.id;
 const get=()=>{try{return JSON.parse(localStorage.getItem(key))||{};}catch{return {};}};
 let draft=get(),secret=draft.secret||Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
 let orderId=draft.orderId||crypto.randomUUID(),receipt=draft.receipt||null,qty=draft.qty||{},pause=draft.pause||{},note=draft.note||'',pending=draft.pending||null;
 $('name').value=draft.name||localStorage.getItem('wappan-demo-name')||'';$('name').disabled=!!receipt;
 $('date').textContent=c.date.replaceAll('-','/')+' 着';$('note').value=note;
 const persist=()=>{localStorage.setItem(key,JSON.stringify({name:$('name').value,secret,orderId,receipt,qty,pause,note,pending}));localStorage.setItem('wappan-demo-name',$('name').value);};
 const total=()=>{let sum=0,wishes=0;for(const p of c.products){const n=qty[p.id]||0;if(p.wish)wishes+=(p.price||0)*n;else sum+=(p.price||0)*n;}$('total').textContent=yen(sum);$('wish-total').textContent=wishes?'掲載外希望（目安） '+yen(wishes):'';};
 const draw=()=>{
  const expanded=new Set([...$('categories').querySelectorAll('details[open]')].map(x=>x.dataset.category));$('categories').replaceChildren();$('pause-options').replaceChildren();
  const open=c.categories.filter(x=>x.status==='open');
  for(const cat of c.categories){
   const details=el('details',null,cat.status==='open'?'':'closed');details.dataset.category=cat.id;details.open=expanded.has(cat.id)&&cat.status==='open';
   const summary=el('summary',cat.label+'の注文');let count=el('span','', 'count');summary.append(count,el('span',cat.status==='open'?cat.date.slice(5).replace('-','/')+' 〆切':cat.status==='sent'?'発注済み':'受付終了','date'));details.append(summary);
   const refresh=()=>{const n=c.products.filter(p=>p.category===cat.id).reduce((s,p)=>s+(qty[p.id]||0),0);count.textContent=n?n+'点':'';};
   for(const listed of [true,false]){
    const products=c.products.filter(p=>p.category===cat.id&&p.listed===listed);
    if(!listed&&products.length){const w=el('div',null,'wish');w.append(el('strong','こちらの商品もご注文いただけます。'),el('p','お店の状況によっては、ご用意できない場合や、価格が変更になる場合があります。'));details.append(w);}
    for(const p of products){
     const row=el('div',null,'product'),info=el('div');info.append(el('strong',p.name),el('div',yen(p.price), 'muted'));row.append(info);
     const step=el('div',null,'step'),minus=el('button','−'),n=el('output',qty[p.id]||0),plus=el('button','＋');minus.setAttribute('aria-label',p.name+'を減らす');plus.setAttribute('aria-label',p.name+'を増やす');
     const update=()=>{n.textContent=qty[p.id]||0;minus.disabled=cat.status!=='open'||!(qty[p.id]>0);plus.disabled=cat.status!=='open'||(qty[p.id]||0)>=99;refresh();total();};
     for(const [button,delta] of [[minus,-1],[plus,1]])button.onclick=()=>{qty[p.id]=Math.max(0,Math.min(99,(qty[p.id]||0)+delta));persist();update();};
     step.append(minus,n,plus);row.append(step);details.append(row);update();
    }
   }
   if(cat.status!=='open'){details.removeAttribute('open');summary.onclick=e=>e.preventDefault();}
   $('categories').append(details);
   const l=el('label',null,'pause-row'),cb=el('input');cb.type='checkbox';cb.checked=!!pause[cat.id];cb.disabled=cat.status!=='open';cb.onchange=()=>{pause[cat.id]=cb.checked;persist();};l.append(cb,el('span',cat.label+'を休む'+(cb.disabled?'（受付終了）':'')));$('pause-options').append(l);
  }
  const all=el('button','受付中のすべてを休む','secondary');all.disabled=!open.length;all.onclick=()=>{open.forEach(x=>pause[x.id]=true);persist();draw();};$('pause-options').prepend(all);total();$('send').disabled=!open.length&&!pending;
  $('receipt').replaceChildren();
  if(receipt){$('receipt').append(el('strong','受付済み（試作）'),el('p','受付番号 '+receipt.orderId.slice(0,8)+' ・変更 '+receipt.revision+' 回目'));
   for(const s of Object.values(receipt.sections)){$('receipt').append(el('p',c.categories.find(x=>x.id===s.category)?.label||s.category));for(const l of s.lines)$('receipt').append(el('div',l.name+' × '+l.qty+'　'+yen(l.price==null?null:l.price*l.qty)));if(s.pause)$('receipt').append(el('div','今回の定期注文休止を希望'));if(s.note)$('receipt').append(el('div','補足：'+s.note));}
   $('send').textContent='変更を送信';
  }
 };
 $('name').oninput=persist;$('note').oninput=()=>{note=$('note').value;persist();};
 draw();
 $('send').onclick=async()=>{
  if(!$('name').value.trim()){message('注文者名を入力してください');return;}
  $('send').disabled=true;message('');
  try{
   if(!pending){
    const changes={};for(const cat of c.categories.filter(x=>x.status==='open')){
     const lines=c.products.filter(p=>p.category===cat.id&&qty[p.id]>0).map(p=>({id:p.id,qty:qty[p.id]}));
     const old=receipt?.sections[cat.id],section={lines,pause:!!pause[cat.id],note};
     const previous={lines:old?.lines.map(x=>({id:x.id,qty:x.qty}))||[],pause:!!old?.pause,note:old?.note||''};
     if(JSON.stringify(section)!==JSON.stringify(previous))changes[cat.id]=section;
    }
    if(!Object.keys(changes).length)throw Error('新しい注文・変更はありません');
    pending={requestId:crypto.randomUUID(),orderId,name:$('name').value.trim(),expected:receipt?.revision||0,catalogId:c.id,version:c.version,changes};persist();
   }
   receipt=await api('/api/order',pending,secret);pending=null;persist();$('name').disabled=true;message('試作の受付が完了しました。');draw();
  }catch(e){message('未受付・要確認：'+e.message+'。通信障害の場合は再送できます。');if(e.definitive||!pending){pending=null;persist();try{c=await api('/api/catalog');draw();}catch{}}}
  finally{$('send').disabled=!c.categories.some(x=>x.status==='open')&&!pending;}
 };
}
function initStaff(){
 let v,review,opts={mapping:{},pauseVerified:[],approveWishes:[]};const token=()=>$('key').value;
 const call=(path,b)=>api('/api/staff'+path,b,token());
 const render=()=>{
  $('staff-content').hidden=false;$('status').replaceChildren();$('category').replaceChildren();
  for(const c of v.catalog.categories){const row=el('div',null,'staff-row');row.append(el('strong',c.label+'：'+({open:'受付中',closed:'受付終了',sent:'送信済み'}[c.status])),el('span',c.date));
   if(c.status==='open'){const date=el('input');date.type='date';date.value=c.date;date.setAttribute('aria-label',c.label+'の園内締切');const change=el('button','締切を変更','secondary');change.onclick=async()=>{try{v=await call('/deadline',{category:c.id,date:date.value,revision:v.revision});render();message('園内受付締切と案内文を更新しました。');}catch(e){message(e.message);}};row.append(date,change);const b=el('button','受付終了（試作）','secondary');b.onclick=async()=>{try{v=await call('/close',{category:c.id});render();}catch(e){message(e.message);}};row.append(b);}
   $('status').append(row);const o=el('option',c.label);o.value=c.id;o.disabled=c.status!=='closed';$('category').append(o);
  }
  const close=v.catalog.categories.find(c=>c.status==='closed');if(close)$('category').value=close.id;
  $('invite').value=v.invitation;$('fax').replaceChildren();
  for(const x of v.imports||[])for(const w of x.wishes||[])if(!x.applied[w.id]){const b=el('button','仕入先確認済みとして再確認','secondary');b.onclick=()=>{opts.approveWishes.push(x.orderId+':'+w.id);$('category').value=x.category;$('preview').click();};$('fax').append(el('p','未確定の掲載外希望：'+w.name+' × '+w.qty),b);}
  for(const l of v.fax)$('fax').append(el('div',l.name+'　'+l.quantity+'販売単位','staff-row'));
  $('preview-result').replaceChildren();$('import').disabled=true;
 };
 $('load').onclick=async()=>{try{v=await call('');render();message('');}catch(e){message(e.message);}};
 $('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('invite').value);message('コピーしました');}catch{$('invite').select();message('選択した文をコピーしてください');}};
 $('preview').onclick=async()=>{try{review=await call('/preview',{category:$('category').value,options:opts});const p=review.preview,box=$('preview-result');box.replaceChildren(el('strong','取り込み '+p.proposals.length+'回答／保留 '+p.held.length+'回答'));
  for(const x of p.changes)box.append(el('p',v.buyers.find(b=>b.id===x.buyerId)?.name+' — '+v.catalog.products.find(p=>p.id===x.id)?.name+'：'+x.before+' → '+x.after));
  for(const x of p.proposals)for(const w of x.wishes)if(!x.applied[w.id]){const b=el('button','仕入先確認済みとして再確認','secondary');b.onclick=()=>{opts.approveWishes.push(x.orderId+':'+w.id);$('preview').click();};box.append(el('p','掲載外希望：'+w.name+' × '+w.qty),b);}
  for(const h of p.held){box.append(el('p',h.name+'：'+h.reason));const s=el('select');s.append(el('option','購入者を選択'));s.firstChild.value='';for(const b of v.buyers){const o=el('option',b.name);o.value=b.id;s.append(o);}s.onchange=()=>{if(s.value)opts.mapping[h.orderId]=s.value;};const b=el('button','本人・回答確認後に再確認','secondary');b.onclick=()=>{if(s.value){opts.pauseVerified.push(h.orderId);$('preview').click();}else message('購入者を選択してください');};box.append(s,b);}
  $('import').disabled=!p.proposals.length;message('');
 }catch(e){message(e.message);}};
 $('import').onclick=async()=>{try{v=await call('/import',{category:review.preview.category,options:opts,revision:review.revision,preview:review.preview});render();message('架空データに取り込みました。');}catch(e){message(e.message);}};
 $('sent').onclick=async()=>{try{v=await call('/sent',{category:$('category').value});render();message('架空の送信済み記録を保存しました。');}catch(e){message(e.message);}};
}
