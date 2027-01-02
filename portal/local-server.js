import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixture} from './fixture.js';
import {categoryState,invitation} from './catalog.js';
import {submit,ownReceipt,responseBatch} from './protocol.js';
import {previewBatch,applyBatch,faxPreview} from './import.js';
import {recordDispatch,planDispatch} from '../src/supplier-order.js';
const hash=s=>createHash('sha256').update(s).digest('hex');
const clone=x=>structuredClone(x);
export function createDemoServer({dbPath=':memory:'}={}){
 const db=new DatabaseSync(dbPath);
 db.exec('CREATE TABLE IF NOT EXISTS demo (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
 db.prepare('INSERT OR IGNORE INTO demo VALUES(1,?)').run(JSON.stringify(fixture()));
 const read=()=>JSON.parse(db.prepare('SELECT data FROM demo WHERE id=1').get().data);
 const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const d=read(),result=fn(d);db.prepare('UPDATE demo SET data=? WHERE id=1').run(JSON.stringify(d));db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
 const token=randomBytes(32).toString('hex');
 const publicCatalog=d=>({...d.portal.catalog,categories:d.portal.catalog.categories.map(c=>({...c,status:categoryState(c,d.now)}))});
 const staffView=d=>({catalog:publicCatalog(d),revision:d.revision,now:d.now,buyers:d.state.buyers.map(b=>({id:b.id,name:b.name})),orders:d.state.rounds[0].orders,imports:d.state.portalImports||[],fax:faxPreview(d.state,d.state.rounds[0]),invitation:invitation([d.portal.catalog],{now:d.now,urlFor:()=> '（承認後の専用URL）'}),dispatches:d.state.supplierDispatches});
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
  try{
   const url=new URL(req.url,'http://localhost'),path=url.pathname;
   if(req.method==='GET'&&['/','/staff','/ui.js','/style.css'].includes(path)){
    const file=path==='/'?'buyer.html':path==='/staff'?'staff.html':path.slice(1);
    res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8'});
    res.end(readFileSync(new URL('./'+file,import.meta.url)));return;
   }
   const auth=req.headers.authorization?.replace(/^Bearer /,'')||'';
   if(path.startsWith('/api/staff')&&auth!==token){send(403,{error:'係の認証が必要です'});return;}
   if(req.method==='GET'&&path==='/api/catalog'){send(200,publicCatalog(read()));return;}
   if(req.method==='GET'&&path==='/api/staff'){send(200,staffView(read()));return;}
   if(req.method==='GET'&&path.startsWith('/api/order/')){send(200,ownReceipt(read().portal,path.split('/').at(-1),hash(auth)));return;}
   if(req.method!=='POST'){send(404,{error:'見つかりません'});return;}
   if(!/^application\/json(?:;|$)/.test(req.headers['content-type']||''))throw Error('形式を確認してください');
   let body='';for await(const chunk of req){body+=chunk;if(body.length>100000)throw Error('入力が大きすぎます');}
   const b=JSON.parse(body);
   if(path==='/api/order'){
    if(!/^[0-9a-f]{64}$/.test(auth))throw Error('変更用情報が必要です');
    send(200,tx(d=>submit(d.portal,b,hash(auth),d.now)));return;
   }
   if(path==='/api/staff/deadline'){
    send(200,tx(d=>{if(b.revision!==d.revision)throw Error('再確認してください');const c=d.portal.catalog.categories.find(x=>x.id===b.category);if(!c||categoryState(c,d.now)!=='open'||!/^\d{4}-\d{2}-\d{2}$/.test(b.date||'')||!Number.isFinite(Date.parse(b.date))||new Date(b.date+'T00:00:00Z').toISOString().slice(0,10)!==b.date||b.date>d.portal.catalog.date)throw Error('変更可能な締切を確認してください');c.closesAt=b.date+c.closesAt.slice(10);c.date=b.date;d.state.rounds[0].orderDeadlines={...d.state.rounds[0].orderDeadlines,[c.id]:b.date};d.portal.catalog.version++;d.revision++;return staffView(d);}));return;
   }
   if(path==='/api/staff/close'){
    send(200,tx(d=>{const c=d.portal.catalog.categories.find(x=>x.id===b.category);if(!c||c.sent)throw Error('区分を確認してください');c.closed=true;d.portal.catalog.version++;d.revision++;return staffView(d);}));return;
   }
   if(path==='/api/staff/preview'||path==='/api/staff/import'){
    const work=d=>{const batch=responseBatch(d.portal,b.category,d.now),options={...b.options,fixed:d.fixed},p=previewBatch(d.state,batch,d.portal.catalog,options);
     if(path.endsWith('/preview'))return {revision:d.revision,preview:p};
     if(b.revision!==d.revision)throw Error('再確認してください');
     const next=applyBatch(d.state,batch,d.portal.catalog,options,b.preview);
     if(p.proposals.length){d.state=next;d.revision++;}return staffView(d);
    };
    send(200,path.endsWith('/preview')?work(read()):tx(work));return;
   }
   if(path==='/api/staff/sent'){
    send(200,tx(d=>{const c=d.portal.catalog.categories.find(x=>x.id===b.category);if(!c||categoryState(c,d.now)!=='closed')throw Error('先に受付終了してください');
     const batch=responseBatch(d.portal,c.id,d.now),remaining=batch.responses.some(x=>!d.state.portalImports?.some(y=>y.orderId===x.orderId&&y.category===c.id&&JSON.stringify(y.section)===JSON.stringify(x.section)));
     if(remaining)throw Error('未取り込みの回答があります');
     if(d.state.portalImports?.some(y=>y.category===c.id&&y.wishes.some(w=>!y.applied[w.id])))throw Error('未確認の掲載外希望があります');
     const r=d.state.rounds[0],template=d.state.supplierTemplates.find(t=>t.kind===c.id),plan=planDispatch(d.state,r,template);
     if(plan.issues.length)throw Error(plan.issues.join('、'));
     recordDispatch(d.state,{id:crypto.randomUUID(),roundId:r.id,kind:c.id,sentAt:new Date(d.now).toISOString(),lines:plan.lines.map(x=>({productId:x.id,name:x.name,qty:x.qty,slicedQty:x.slicedQty||0})),pdf:'架空送信記録',issues:[]});
     c.sent=true;d.portal.catalog.version++;d.revision++;return staffView(d);
    }));return;
   }
   send(404,{error:'見つかりません'});
  }catch(e){send(409,{error:e.message});}
 });
 return {server,token,read,close:()=>{server.close();db.close();}};
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 const demo=createDemoServer({dbPath:process.env.DEMO_DB||':memory:'});
 demo.server.listen(Number(process.env.PORT)||8787,'127.0.0.1',()=>console.log('架空データ専用 http://127.0.0.1:'+demo.server.address().port+' /staff\n係確認用キー: '+demo.token));
}
