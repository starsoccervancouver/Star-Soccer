import {createHmac,timingSafeEqual} from 'node:crypto';
import {canonical,nativeId} from './native-ledger.mjs';
import {deny} from './coach-store.mjs';

function committed(db,{key,actor,action,record,payload},apply){
 const saved=canonical(payload);
 return db.transaction(()=>{
  const previous=db.get('SELECT actor,action,record,payload FROM ol_event WHERE key=?',key);
  if(previous){
   if(previous.actor!==actor||previous.action!==action||previous.record!==record||previous.payload!==saved)deny('LEDGER_CONFLICT',409);
   return {id:record,replay:true};
  }
  apply();
  db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,actor,action,new Date().toISOString(),record,saved);
  return {id:record,replay:false};
 });
}
export function correctAttendance(db,actor,input){
 if(actor?.role!=='owner')deny('OWNER_ONLY',403);
 const {id,key,expected,mark}=input,marks=['Not marked','Present','Absent'];
 if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id)||typeof key!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(key)||!marks.includes(mark)||!marks.includes(expected))deny('INVALID_REQUEST',400);
 return committed(db,{key:'attendance:'+key,actor:actor.email,action:'attendance-correction',record:id,payload:{expected,mark}},()=>{
  const saved=db.get("SELECT status FROM ol_record WHERE id=? AND kind='Attendance'",id);
  if(!saved||saved.status!==expected)deny('LEDGER_CONFLICT',409);
  db.run('UPDATE ol_record SET status=? WHERE id=?',mark,id);
 });
}
// Staging ingress is reachable only through an explicitly bound private service.
// This records intake evidence for review. Booking acceptance and correspondence are separate workflows.
export async function stageIntake(request,db,secret,now=Date.now()){
 const fail=status=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
 if(!secret||secret.length<32||request.method!=='POST'||new URL(request.url).search)return fail(403);
 const time=request.headers.get('X-Ledger-Time')||'',sig=request.headers.get('X-Ledger-Signature')||'';
 if(!/^\d{13}$/.test(time)||Math.abs(now-Number(time))>60000||!/^[a-f0-9]{64}$/.test(sig))return fail(401);
 if(request.headers.get('content-type')!=='application/json')return fail(415);
 const reader=request.body?.getReader();if(!reader)return fail(400);
 let size=0;const parts=[];
 for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384){await reader.cancel();return fail(413);}parts.push(value);}
 const body=Buffer.concat(parts),mac=createHmac('sha256',secret).update('intake-v1\n'+time+'\n').update(body).digest();
 if(!timingSafeEqual(Buffer.from(sig,'hex'),mac))return fail(401);
 const minute=Math.floor(now/60000);
 const quota=db.transaction(()=>{const old=db.get('SELECT minute,requests FROM ol_quota WHERE principal=?','service:intake');const n=old?.minute===minute?old.requests+1:1;db.run('INSERT OR REPLACE INTO ol_quota VALUES(?,?,?)','service:intake',minute,n);return n;});
 if(quota>60)return fail(429);
 let input;try{input=JSON.parse(body);}catch{return fail(400);}
 if(!input||typeof input.messageId!=='string'||Object.keys(input).sort().join(',')!=='messageId,receivedAt,registrationKind,subject'||!/^[-\w]{8,100}$/.test(input.messageId)||typeof input.subject!=='string'||!input.subject.trim()||input.subject.length>240||!['camp','weekly','private','selectivo','pass'].includes(input.registrationKind)||typeof input.receivedAt!=='string'||!Number.isFinite(Date.parse(input.receivedAt)))return fail(400);
 const source=db.get('SELECT base FROM ol_import');
 if(!source||!db.get("SELECT kind FROM ol_catalog WHERE kind='Email Intake'"))return fail(503);
 const id=nativeId(source.base,'native-intake',input.messageId);
 try{
  const receipt=committed(db,{key:'intake:'+input.messageId,actor:'service:intake',action:'capture',record:id,payload:input},()=>{
   db.run('INSERT INTO ol_record VALUES(?,?,?,?,?,?,?,?)',id,'Email Intake','native:'+input.messageId,input.receivedAt,input.subject,'Needs review',new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(input.receivedAt)),JSON.stringify(input));
  });
  return Response.json(receipt,{status:receipt.replay?200:201,headers:{'Cache-Control':'no-store'}});
 }catch(error){if(error.code==='LEDGER_CONFLICT')return fail(409);throw error;}
}
