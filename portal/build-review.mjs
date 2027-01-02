import {readFileSync,writeFileSync} from 'node:fs';
import {build} from 'esbuild';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const body=f=>read(f).match(/<body[^>]*>([\s\S]*?)<script type="module"/)[1];
// The mock UI replaces initialState on screen, but an IIFE can still contain
// unused default buyer/contact data in the bundle. Strip it at build time,
// without touching the real app's source or its default configuration.
const replaceOne=(source,pattern,replacement)=>{
 if(!pattern.test(source))throw Error('Review sanitizer: source shape changed');
 return source.replace(pattern,replacement);
};
const result=await build({entryPoints:['portal/offline-review.js'],bundle:true,platform:'browser',format:'iife',minify:true,write:false,plugins:[{
 name:'private-review-no-production-seeds',
 setup(b){
  b.onLoad({filter:/[/\\]src[/\\](domain|supplier-order)\.js$/},args=>{
   let contents=readFileSync(args.path,'utf8');
   if(args.path.endsWith('domain.js')){
    contents=replaceOne(contents,/export function initialState\(\) \{[\s\S]*?  return \{/,'export function initialState() {\n  const products = [];\n  return {');
    contents=replaceOne(contents,/    buyers: \[([\s\S]*?)\],\n    rounds: \[\],/,'    buyers: [],\n    rounds: [],');
    contents=replaceOne(contents,/goals: \{ 2026: 50000 \}/,'goals: {}');
   }else{
    contents=replaceOne(contents,/export const defaultSettings=\{contact:'[^']*',customer:'[^']*'/,"export const defaultSettings={contact:'架空担当者',customer:'架空の発注者'");
   }
   return {contents,loader:'js'};
  });
 }
}]});
const js=result.outputFiles[0].text;
const decoded=js.replace(/\\u([\da-f]{4})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)));
if(/https?:\/\/|supabase\.co/.test(decoded))throw Error('Review bundle must not include an external API URL');

const html='<!doctype html><html lang="ja"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="connect-src &apos;none&apos;"><meta name="viewport" content="width=device-width,initial-scale=1"><title>わっぱん 注文受付 試作</title><style>'+read('style.css')+' .reviewbar{padding:10px 16px;background:#fff5df;font-size:13px}.reviewbar a{color:#075b3d;margin-right:10px}.reviewbar button{min-height:36px;font-size:12px;background:#fff;color:#5a4000;border-color:#cdb55a}</style><body><div class="reviewbar"><b>非公開試作：実際の注文・送信は行われません。</b><div><a id="switch-review" href="#staff">係の試作画面へ</a><button id="reset-review">試作の入力をリセット</button></div></div><div id="review-root"></div><template id="buyer-template">'+body('buyer.html')+'</template><template id="staff-template">'+body('staff.html')+'</template><script>'+js.replaceAll('</script','<\\/script')+'</script></body></html>';
const path=process.argv[2]||'portal-review.html';writeFileSync(path,html);console.log(path,Buffer.byteLength(html));
