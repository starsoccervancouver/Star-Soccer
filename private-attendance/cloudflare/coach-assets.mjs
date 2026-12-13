/* Public UI files bypass the serialized roster writer. APIs and private data never enter this cache. */
import * as files from './assets.generated.mjs';
import {Buffer} from 'node:buffer';
const security={'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Strict-Transport-Security':'max-age=31536000','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",'Permissions-Policy':'publickey-credentials-create=(self), publickey-credentials-get=(self), camera=(), microphone=(self), geolocation=()'};
const decode=value=>Buffer.from(value,'base64');
function preferredEncoding(request){
 const accepted=request.cf?.clientAcceptEncoding??request.headers.get('accept-encoding')??'';
 const weights=new Map();
 for(const item of accepted.toLowerCase().split(',')){
  const match=/^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(item);
  if(match)weights.set(match[1],Number(match[2]??1));
 }
 let chosen=null,best=0;
 for(const encoding of ['br','gzip','identity']){
  const weight=weights.get(encoding)??(encoding==='identity'?0:weights.get('*')??0);
  if(weight>best){best=weight;chosen=encoding;}
 }
 return chosen??((weights.get('identity')??weights.get('*'))===0?null:'identity');
}
export function createCoachAssetServer(assets,builds,hashes){
 const decoded=new Map();
 return request=>{
  const url=new URL(request.url);if(!['GET','HEAD'].includes(request.method))return null;
  const base=url.pathname==='/coachdesk'||url.pathname.startsWith('/coachdesk/')?'/coachdesk':'/workspace',build=builds[base];
  let file,hash,compressed,immutable=false;
  const entry=url.pathname===base||url.pathname===base+'/';
  // Search links may add tracking parameters. Use a fixed local destination
  // without a fragment so the browser retains its private Coach Desk route.
  if(url.search)return entry?new Response(null,{status:302,headers:{...security,Location:base,'Cache-Control':'no-store'}}):null;
  if(entry){
   // This document contains only public UI. Preserve no-transform to keep analytics injection off.
   file={body:build.html,type:'text/html; charset=utf-8'};compressed=build.encodedHTML;
  }
  else if(url.pathname===build.jsPath){file={body:build.js,type:'text/javascript; charset=utf-8'};hash=build.jsHash;compressed=build.encodedJS;immutable=true;}
  else if(url.pathname===build.cssPath){file={body:build.css,type:'text/css; charset=utf-8'};hash=build.cssHash;compressed=build.encodedCSS;immutable=true;}
  else{
   let path=url.pathname;
   if(base==='/coachdesk')path='/workspace'+path.slice(base.length);
   if(path==='/workspace/assets/app.css')path='/assets/app.css';if(path==='/workspace/assets/logo.svg')path='/assets/logo.svg';
   file=assets[path];hash=hashes[path];
   if(hash && (path.endsWith('.'+hash+'.woff2')||path.endsWith('.'+hash+'.webp')))immutable=true;
   // Old, unbundled entry points stay usable while an already-open tab finishes loading.
   if(file&&base==='/coachdesk'&&typeof file.body==='string')file={...file,body:file.body.replaceAll('/workspace','/coachdesk').replace(/(["'(])\/assets\//g,'$1/coachdesk/assets/')};
  }
  if(!file)return null;
  const cache=hash?(immutable?'public, max-age=31536000, immutable':'public, max-age=0, must-revalidate'):'no-store';
  const headers={...security,'Content-Type':file.type,'Cache-Control':compressed||!hash?cache+', no-transform':cache};
  if(entry){
   headers['Content-Security-Policy']=security['Content-Security-Policy'].replace("script-src 'self'","script-src 'self' 'sha256-"+build.openingHash+"'");
  }
  const encoding=compressed?preferredEncoding(request):'identity';
  if(compressed)headers.Vary='Accept-Encoding';
  if(!encoding)return new Response(null,{status:406,headers:{...headers,'Cache-Control':'no-store'}});
  const etag=hash?'"'+base.slice(1)+'-'+hash+(encoding==='identity'?'':'-'+encoding)+'"':null;
  if(etag)headers.ETag=etag;
  // Cloudflare may weaken ETags while compressing responses. GET/HEAD use weak comparison.
  if(etag&&request.headers.get('if-none-match')?.split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===etag))return new Response(null,{status:304,headers});
  if(encoding!=='identity'){
   const key=base+':'+(hash||'html')+':'+encoding;
   if(!decoded.has(key))decoded.set(key,decode(compressed[encoding]));
   const body=decoded.get(key);
   headers['Content-Encoding']=encoding;headers['Content-Length']=String(body.byteLength);
   return new Response(request.method==='HEAD'?null:body,{headers,encodeBody:'manual'});
  }
  return new Response(request.method==='HEAD'?null:file.body,{headers});
 };
}
const staticFiles={}, filesByKey=new Map();
for(const [path,key,type]of files.coachAssetEntries){
 if(!filesByKey.has(key))filesByKey.set(key,{body:type==='image/webp'||type.startsWith('font/')?decode(files[key]):files[key],type});
 staticFiles[path]=filesByKey.get(key);
}
export const serveCoachAssets=createCoachAssetServer(staticFiles,files.publicCoachBuilds,files.coachAssetHashes);
