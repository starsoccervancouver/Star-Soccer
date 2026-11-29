import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,dirname,extname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import campaign from '../../campaign-source.js';
import {confirmationTitle,privateReference} from '../../private-attendance/private-booking.mjs';
import {ledger,formMail,confirmation,deliver,parent} from './fixtures.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const hq=resolve(process.argv[2]||resolve(root,'../private-coaching-source-hq'));
const {default:worker}=await import(pathToFileURL(resolve(hq,'dist/server/index.js')));
const {localDatabase}=await import(pathToFileURL(resolve(hq,'scripts/local-database.mjs')));
const db=ledger(), env={DB:localDatabase(),AIRTABLE_READ_TOKEN:'local-only',SE_RANKING_MONTHLY_CAP:'0'};
const siteOrigin='http://127.0.0.1:4391',hqOrigin='http://127.0.0.1:4392';
// Both services are loopback only. The simulated Airtable read is the only upstream available.
globalThis.fetch=async input=>{
  const u=new URL(typeof input==='string'?input:input.url);
  if(u.origin==='https://api.airtable.com' && u.pathname.endsWith('/tblVsKHnBZMlxYavr'))
    return Response.json({records:db.tables.bookings});
  return Response.json({error:'External connections are disabled in this preview.'},{status:503});
};
for(const [search,path,confirmed] of [['?utm_source=google&utm_medium=organic','/programs.html',true],['?utm_source=google&utm_medium=cpc','/program-private-small-group.html',true],['','/program-private-small-group.html',false]]){
  const ref='SS-INQUIRY-'+randomUUID();
  await deliver(db,formMail({'Intake version':'SS-PRIVATE-V1','Client reference':ref,'Visit ID':randomUUID(),'Landing page path':path,
    'Original traffic source':campaign.firstSource(search,'')}));
  if(confirmed)await deliver(db,confirmation(ref));
}
const fixtureRows=()=>db.tables.intake.filter(r=>r.fields.Subject==='Star Soccer private coaching inquiry').map(({fields:f})=>{
  const ref=f['Web client reference'];
  return {ref,path:f['Original landing page'],source:f['Original traffic source'],subject:confirmationTitle(ref),
    confirmed:db.tables.bookings.some(b=>b.fields['Booking reference']===ref)};
}).reverse();
const formTransport=`window.StarFormService={async submit(form,data){
 const fields={};
 for(const k of ['Intake version','Client reference','Visit ID','Landing page path','Original traffic source'])fields[k]=data.get(k)||'';
 const response=await fetch('/preview/inquiry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields)});
 return {response,body:await response.json()};
}};`;
const banner=(privatePage)=>`<aside style="position:fixed;bottom:0;left:0;right:0;background:#10283c;color:white;z-index:99999;padding:10px 4%;font:600 15px/1.6 Arial;text-align:center">Local sample · ${privatePage?'Submit a sample request, then ':''}<a style="color:white;text-decoration:underline" href="${privatePage?'/preview':'/program-private-small-group.html#private-inquiry'}">${privatePage?'review the confirmation':'continue to the private coaching form'}</a></aside><style>body{padding-bottom:64px!important}#private-inquiry{scroll-margin-block:80px}</style>${privatePage?`<script>window.addEventListener('DOMContentLoaded',()=>{const f=document.getElementById('private-inquiry');f.elements.email.value='${parent}';f.elements['Youngest age'].value='10';const feedback=f.querySelector('[data-feedback]');new MutationObserver(()=>{if(feedback.textContent.includes('submitted') && !document.getElementById('fixture-review')){const a=document.createElement('a');a.id='fixture-review';a.href='/preview';a.className='button';a.textContent='Review sample inquiry';feedback.after(a);}}).observe(feedback,{childList:true,subtree:true});});</script>`:''}`;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.avif':'image/avif','.woff2':'font/woff2','.png':'image/png','.jpg':'image/jpeg','.json':'application/json','.ico':'image/x-icon'};
function serve(port,handler){
  const origin='http://127.0.0.1:'+port;
  createServer(async(req,res)=>{
    const send=(status,type,body)=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-src 'none'; base-uri 'none'"});res.end(body);};
    try{
      if(req.headers.host!==new URL(origin).host || !req.url.startsWith('/')||req.url.startsWith('//'))return send(403,'text/plain','Loopback only.');
      if(!['GET','HEAD','POST'].includes(req.method))return send(405,'text/plain','Unsupported method.');
      if(req.method==='POST' && req.headers.origin!==origin)return send(403,'text/plain','Use this local preview.');
      let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>128000)return send(413,'text/plain','Request too large');chunks.push(chunk);}
      await handler(new URL(req.url,origin),req,Buffer.concat(chunks).toString(),send);
    }catch{send(500,'text/plain','Local preview unavailable.');}
  }).listen(port,'127.0.0.1',()=>console.log(origin));
}
serve(4391,async(u,req,body,send)=>{
  if(req.method==='POST'){
    const data=JSON.parse(body);
    if(u.pathname==='/preview/inquiry' && data['Intake version']==='SS-PRIVATE-V1' && privateReference.test(data['Client reference'])){
      await deliver(db,formMail(data));return send(200,'application/json',JSON.stringify({ok:true,success:true}));
    }
    if(u.pathname==='/preview/confirm' && fixtureRows().some(i=>i.ref===data.ref)){
      await deliver(db,confirmation(data.ref));return send(200,'application/json','{"ok":true}');
    }
    return send(400,'application/json','{"success":false}');
  }
  if(u.pathname==='/preview/state')return send(200,'application/json',JSON.stringify({inquiries:fixtureRows()}));
  if(u.pathname==='/'||u.pathname==='/preview')return send(200,mime['.html'],await readFile(new URL('index.html',import.meta.url)));
  if(u.pathname==='/form-service.js')return send(200,mime['.js'],formTransport);
  const path=u.pathname.slice(1);
  if(!/^(?:(?:fonts|site-photos)(?:\/[\w.-]+)*\/)?[\w.-]+\.(?:html|css|js|woff2|webp|avif|jpg|png|svg|json|ico)$/.test(path)||path.includes('..'))return send(404,'text/plain','Not a public preview asset.');
  if(path.endsWith('.json') && path!=='program-catalog.json')return send(404,'text/plain','Unavailable');
  const bytes=await readFile(resolve(root,path)).catch(()=>null);
  if(!bytes)return send(404,'text/plain','Unavailable');
  if(path.endsWith('.html'))return send(200,mime['.html'],bytes.toString().replace('</body>',banner(path==='program-private-small-group.html')+'</body>'));
  return send(200,mime[extname(path)],bytes);
});
serve(4392,async(u,req,body,send)=>{
  const headers=new Headers({'oai-authenticated-user-id':'local-preview','sec-fetch-site':'same-origin','X-Search-HQ-Refresh':'1','Content-Type':'application/json'});
  const response=await worker.fetch(new Request(u,{method:req.method,headers,...(req.method==='POST'?{body}:{})}),env);
  const type=response.headers.get('content-type')||'text/plain';
  if(type.startsWith('text/html')){
    const html=(await response.text()).replace('</body>',`<aside style="position:fixed;right:12px;bottom:12px;background:#10283c;color:white;border-radius:8px;padding:10px 15px;z-index:999"><a href="${siteOrigin}/preview" style="color:white">Local sample · Return to coaching preview</a></aside></body>`);
    return send(response.status,type,html);
  }
  send(response.status,type,Buffer.from(await response.arrayBuffer()));
});
