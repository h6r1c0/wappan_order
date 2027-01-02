import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const body=f=>read(f).match(/<body[^>]*>([\s\S]*?)<script type="module"/)[1];
const js=execFileSync('node_modules/.bin/esbuild',['portal/offline-review.js','--bundle','--platform=browser','--format=iife','--minify'],{encoding:'utf8',maxBuffer:20*1024*1024});
const html='<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>わっぱん 注文受付 試作</title><style>'+read('style.css')+' .reviewbar{padding:10px 16px;background:#fff5df;font-size:13px}.reviewbar a{color:#075b3d;margin-right:10px}.reviewbar button{min-height:36px;font-size:12px;background:#fff;color:#5a4000;border-color:#cdb55a}</style><body><div class="reviewbar"><b>非公開試作：実際の注文・送信は行われません。</b><div><a id="switch-review" href="#staff">係の試作画面へ</a><button id="reset-review">試作の入力をリセット</button></div></div><div id="review-root"></div><template id="buyer-template">'+body('buyer.html')+'</template><template id="staff-template">'+body('staff.html')+'</template><script>'+js.replaceAll('</script','<\\/script')+'</script></body></html>';
const path=process.argv[2]||'portal-review.html';writeFileSync(path,html);console.log(path,Buffer.byteLength(html));
