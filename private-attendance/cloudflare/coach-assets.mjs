/* Public UI files bypass the serialized roster writer. APIs and private data never enter this cache. */
import * as files from './assets.generated.mjs';
import {Buffer} from 'node:buffer';
const security={'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Strict-Transport-Security':'max-age=31536000','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",'Permissions-Policy':'publickey-credentials-create=(self), publickey-credentials-get=(self), camera=(), microphone=(self), geolocation=()'};
const decode=value=>Buffer.from(value,'base64');
function htmlEncoding(request){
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
 const pages=new Map();
 return request=>{
  const url=new URL(request.url);if(!['GET','HEAD'].includes(request.method)||url.search)return null;
  const base=url.pathname==='/coachdesk'||url.pathname.startsWith('/coachdesk/')?'/coachdesk':'/workspace',build=builds[base];
  let file,hash,immutable=false;
  if(url.pathname===base||url.pathname===base+'/'){
   // This document contains only public UI. Preserve no-transform to keep analytics injection off.
   const headers={...security,'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, no-transform',Vary:'Accept-Encoding'};
   const encoding=htmlEncoding(request);
   if(!encoding)return new Response(null,{status:406,headers});
   if(encoding==='identity')return new Response(request.method==='HEAD'?null:build.html,{headers});
   headers['Content-Encoding']=encoding;
   const key=base+':'+encoding;
   if(!pages.has(key))pages.set(key,decode(build.encodedHTML[encoding]));
   const body=pages.get(key);
   headers['Content-Length']=String(body.byteLength);
   return new Response(request.method==='HEAD'?null:body,{headers,encodeBody:'manual'});
  }
  else if(url.pathname===build.jsPath){file={body:build.js,type:'text/javascript; charset=utf-8'};hash=build.jsHash;immutable=true;}
  else if(url.pathname===build.cssPath){file={body:build.css,type:'text/css; charset=utf-8'};hash=build.cssHash;immutable=true;}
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
  const etag=hash?'"'+base.slice(1)+'-'+hash+'"':null,headers={...security,'Content-Type':file.type,'Cache-Control':hash?(immutable?'public, max-age=31536000, immutable':'public, max-age=0, must-revalidate'):'no-store, no-transform',...(etag?{ETag:etag}:{})};
  // Cloudflare may weaken ETags while compressing responses. GET/HEAD use weak comparison.
  if(etag&&request.headers.get('if-none-match')?.split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===etag))return new Response(null,{status:304,headers});
  return new Response(request.method==='HEAD'?null:file.body,{headers});
 };
}
const staticFiles={}, filesByKey=new Map();
for(const [path,key,type]of files.coachAssetEntries){
 if(!filesByKey.has(key))filesByKey.set(key,{body:type==='image/webp'||type.startsWith('font/')?decode(files[key]):files[key],type});
 staticFiles[path]=filesByKey.get(key);
}
export const serveCoachAssets=createCoachAssetServer(staticFiles,files.publicCoachBuilds,files.coachAssetHashes);
