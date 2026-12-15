// Public, account-free intake for one isolated academy. No staff cookies,
// request body or contact data enter a URL, diagnostic message or response.
import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {registrationPage,registrationResult} from './programme-page.mjs';

const lifetime = 2 * 60 * 60000;
const limit = 8192;
const names = new Set(['guardian','email','player','birthDate','consent','ticket']);
const ticketFormat = /^([1-9]\d{0,14})\.(\d{13})\.([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/;

async function readSubmission(request) {
  if (!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))
    return {error:'format'};
  if (Number(request.headers.get('content-length'))>limit) return {error:'large'};
  const reader = request.body?.getReader();
  if (!reader) return {error:'invalid'};
  const chunks=[];
  let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>limit) { await reader.cancel(); return {error:'large'}; }
      chunks.push(value);
    }
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    if (!raw || /%(?![0-9a-f]{2})/i.test(raw)) return {error:'invalid'};
    const fields=Object.create(null);
    for (const [name,value] of new URLSearchParams(raw)) {
      if (!names.has(name) || Object.hasOwn(fields,name) || value.includes('\uFFFD')) return {error:'invalid'};
      fields[name]=value;
    }
    return {fields};
  } catch { return {error:'invalid'}; }
}

export function registrationHandler({club,registrations,accepting,origin,key}) {
  const mac = text=>createHmac('sha256',key).update('camp-form-v1\n'+origin+'\n'+text).digest('base64url');
  function issue(token,version) {
    const content=[version,Date.now()+lifetime,randomUUID()].join('.');
    return content+'.'+mac(token+'\n'+content);
  }
  function verify(token,ticket) {
    const parts=typeof ticket==='string' && ticketFormat.exec(ticket);
    if (!parts) return null;
    const [,version,deadline,requestId,signature]=parts;
    const expected=mac(token+'\n'+ticket.slice(0,ticket.lastIndexOf('.')));
    if (!timingSafeEqual(Buffer.from(signature),Buffer.from(expected))) return null;
    return {expired:Number(deadline)<=Date.now(),version:Number(version),requestId};
  }
  // Per-instance abuse guard only. The durable ledger separately enforces
  // capacity, uniqueness and replays across evictions and concurrent requests.
  const rates=new Map();
  let windowStart=0;
  function allowed(request) {
    const now=Date.now();
    if (now-windowStart>=60000) { rates.clear(); windowStart=now; }
    const client=mac('rate\n'+(request.headers.get('cf-connecting-ip')||'unknown'));
    const count=rates.get(client)||0;
    if (count>=40 || (!count && rates.size>=2000)) return false;
    rates.set(client,count+1);
    return true;
  }
  return async (request,token)=>{
    const respond = status=>registrationResult(club,{status});
    if (request.method!=='POST') {
      const current=registrations.offer(token);
      const open=accepting && current && !current.full && !current.closed;
      const ticket=open && request.method==='GET' ? issue(token,current.version) : '';
      return registrationPage(club,current,request.method,ticket,accepting);
    }
    if (!accepting) return respond('unavailable');
    if (!allowed(request)) return respond('limited');
    const site=request.headers.get('sec-fetch-site');
    if (request.headers.get('origin')!==origin || (site && site!=='same-origin')) return respond('forbidden');
    const {error,fields}=await readSubmission(request);
    if (error) return respond(error);
    const {ticket,...input}=fields;
    const claim=verify(token,ticket);
    if (!claim) return respond('forbidden');
    if (claim.expired) return respond('expired');
    try {
      const result=registrations.submit(token,{...input,version:claim.version,requestId:claim.requestId});
      return registrationResult(club,result);
    } catch {
      // A lost acknowledgement is safe to retry with this exact form.
      return respond('retry');
    }
  };
}
