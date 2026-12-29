import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {restoreLedgerBackup} from './ledger-backup.mjs';

// One alarm on its own private object. Neither the production SQL connection
// nor the mailbox alarm is used for restoring or scheduling retries.
const name='restore-check-2026-12-29',mailbox='private-gmail-ledger-v1';
const path='https://ledger-migration.internal/'+name+'/';
const prefix='coach-desk/native-ledger/v1/';
const target='2026-12-29', prior='2026-12-28';
export const due=Date.parse(target+'T12:00:00Z');
const stop=due+86400000;
const production=env=>env.COACH_MAIN_ORIGIN==='https://starsoccer.ca'&&
 env.ATTENDANCE_MODE==='live'&&env.OWNER_APPROVED==='true'&&env.LIVE_EMAIL_SENDS==='false';
const retry=120000;
const checksum=bytes=>createHash('sha256').update(bytes).digest('hex');
const keyFor=day=>prefix+day+'.cdesk';
const action=Object.freeze({
 MISSING:'The December 29 archive is missing. Check the scheduled backup and R2.',
 ACCESS:'The backup could not be read. Check R2 access and the recovery key.',
 STALE:'The archive was outside the expected backup window. Check the backup timestamp.',
 DAMAGED:'The encrypted archive failed its size or checksum check. Preserve the previous copy.',
 RESTORE:'The isolated restore or ledger checks failed. Check the archive and recovery key.',
 PREVIOUS:'The December 28 recovery point could not be verified. Check the prior object in R2.',
 INTERRUPTED:'The restore check did not finish. Check the private worker and restore again in isolation.'
});
export const issueText=code=>Object.hasOwn(action,code)?action[code]:null;
// A fixed self-addressed operations alert, never a parent-mail operation.
// No recipient, subject, or message text comes from an incoming request.
export async function backupOwnerAlert({storage,code,now,profile,sent,post}){
 const owner='romeo@starsoccer.ca',messageId='native-restore-check-20261229@starsoccer.ca';
 const key=name+':owner-alert';
 if(now<due||now>=stop||!issueText(code))return {delivered:false};
 const prior=await storage.get(key);
 if(prior==='sent')return {delivered:true};
 if((await profile())?.emailAddress?.toLowerCase()!==owner)throw Error('WRONG_MAILBOX');
 // The mailbox coordinator serializes delivery. Following an uncertain POST
 // reconcile instead of posting again, even after a worker restart.
 if((await sent(messageId))?.messages?.length){
  await storage.put(key,'sent');return {delivered:true};
 }
 if(prior==='requested')return {delivered:false};
 const raw=Buffer.from(['From: '+owner,'To: '+owner,'Message-ID: <'+messageId+'>',
  'Subject: Coach Desk backup needs attention - December 29, 2026',
  'Content-Type: text/plain; charset=UTF-8','',issueText(code),'',
  'The December 28 backup from 4:45 a.m. Vancouver time passed its independent restore test.',
  'No production records were changed.'].join('\r\n')).toString('base64url');
 await storage.put(key,'requested');
 const response=await post(raw);
 if([401,403,429].includes(response.status))await storage.delete(key);
 if(!response.ok||!(await response.json())?.id)throw Error('BACKUP_ALERT_NOT_CONFIRMED');
 await storage.put(key,'sent');return {delivered:true};
}
const fault=code=>{throw Error(code);};
async function verifyObject(env,open,day,now){
 const bucket=env.NATIVE_LEDGER_BACKUPS;
 if(env.NATIVE_LEDGER_BACKUP!=='true'||!bucket||!env.NATIVE_LEDGER_BACKUP_KEY)fault('ACCESS');
 const object=await bucket.get(keyFor(day));
 if(!object)fault('MISSING');
 const earliest=Date.parse(day+'T11:45:00Z');
 const recent=date=>Number.isFinite(date)&&date>=earliest&&date<earliest+3600000&&date<=now+60000;
 if(object.key!==keyFor(day)||!recent(object.uploaded?.valueOf()))fault('STALE');
 if(!(object.size>28&&object.size<17*1024*1024))fault('DAMAGED');
 const bytes=new Uint8Array(await object.arrayBuffer());
 if(object.size!==bytes.byteLength||checksum(bytes)!==object.customMetadata?.sha256)fault('DAMAGED');
 let result;
 try{
  result=await open(db=>restoreLedgerBackup({db,bytes,secret:env.NATIVE_LEDGER_BACKUP_KEY}));
 }catch{fault('RESTORE');}
 if(!recent(Date.parse(result.createdAt)))fault('STALE');
 if(!result.records||!result.relationships||!result.receipts||!result.journal)fault('RESTORE');
 return {createdAt:result.createdAt,records:result.records,relationships:result.relationships,
  receipts:result.receipts,journal:result.journal,queueEntries:result.queueEntries};
}
export async function verifyMorning(env,open,now){
 const result=await verifyObject(env,open,target,now);
 const old=await env.NATIVE_LEDGER_BACKUPS.head(keyFor(prior));
 if(!old||old.key!==keyFor(prior)||old.size!==1668196||
    old.customMetadata?.sha256!=='7d6a781e117bb3a2b5b4229d1de2d9cc8614b9b7190fb87980011f5a164ead79')fault('PREVIOUS');
 return result;
}
const call=async(env,id,op)=>{
 const binding=env.ATTENDANCE_COORDINATOR;
 const response=await binding.get(binding.idFromName(id)).fetch(path+op,{method:'POST'});
 if(!response.ok)throw Error('CHECK_UNAVAILABLE');
 return response.json();
};
export async function arm(storage,now){
 if(now>=stop)return {status:'expired'};
 const state=await storage.get('check');
 if(state?.terminal)return state;
 const at=await storage.getAlarm();
 if(!state)await storage.put('check',{status:'armed',attempts:0});
 if(at==null)await storage.setAlarm(Math.max(now+1000,due,state?.next||0));
 return {status:'armed',at:await storage.getAlarm()};
}
export async function attempt(storage,verify,notify,now){
 const state=await storage.get('check');
 if(!state||state.terminal||now<due||now>=stop)return;
 if(state.next>now){await storage.setAlarm(state.next);return;}
 const count=state.attempts+1;
 // An interruption or CPU limit cannot turn a missing result into success.
 await storage.setAlarm(now+retry);
 if(state.status!=='failed'){
  let reason='INTERRUPTED';
  if(count<=3){
   await storage.put('check',{status:'running',attempts:count,next:now+retry});
   let result;
   try{result=await verify();}
   catch(e){reason=issueText(e?.message)?e.message:'ACCESS';}
   if(result){
    await storage.put('check',{status:'verified',terminal:true,attempts:count,result});
    await storage.deleteAlarm();return;
   }
   if(count<3){
    await storage.put('check',{status:'retry',attempts:count,next:now+retry,reason});return;
   }
  }
  await storage.put('check',{status:'failed',attempts:count,reason,alerts:0});
 }
 const failure=await storage.get('check');
 if(failure.alerts>=4){
  await storage.put('check',{...failure,terminal:true,delivered:false});
  await storage.deleteAlarm();console.error('NATIVE_BACKUP_OWNER_ALERT_FAILED');return;
 }
 const alerts=failure.alerts+1;
 await storage.put('check',{...failure,alerts,next:now+retry});
 let delivered=false;
 try{delivered=(await notify(failure.reason))?.delivered===true;}catch{}
 const terminal=delivered||alerts>=4;
 await storage.put('check',{...failure,alerts,terminal,delivered,next:now+retry});
 if(terminal)await storage.deleteAlarm();
 if(terminal&&!delivered)console.error('NATIVE_BACKUP_OWNER_ALERT_FAILED');
}
export function withRecoveryCheck(Base,open){
 return class extends Base{
  isCheck(){
   const id=this.env.ATTENDANCE_COORDINATOR?.idFromName?.(name);
   return !!id&&this.ctx.id?.toString()===id.toString();
  }
  async alarm(){
   if(this.isCheck()){
    if(!production(this.env))return;
    return this.schedule(()=>attempt(this.ctx.storage,
    ()=>verifyMorning(this.env,open,Date.now()),code=>call(this.env,mailbox,'alert/'+code),Date.now()));
   }
   // The ordinary mailbox heartbeat provisions the independent alarm before
   // the backup is due. If needed a later heartbeat can re-arm a lost alarm.
   if(Date.now()>=due-86400000&&Date.now()<stop&&production(this.env)&&this.liveRole()==='mailbox'&&
      (!this.lastArmed||Date.now()-this.lastArmed>=900000)){
    this.ctx.waitUntil(call(this.env,name,'arm').then(state=>{this.lastArmed=state.terminal?stop:Date.now();})
     .catch(()=>console.error('NATIVE_BACKUP_ARM_FAILED')));
   }
   return super.alarm();
  }
  fetch(request){
   if(!request.url.startsWith(path))return super.fetch(request);
   if(!production(this.env))return new Response(null,{status:404});
   if(request.method!=='POST')return new Response(null,{status:405});
   const op=request.url.slice(path.length);
   return this.schedule(async()=>{
    const storage=this.ctx.storage;
    if(this.isCheck()){
     if(op==='arm')return Response.json(await arm(storage,Date.now()));
     if(op==='status'){
      const state=await storage.get('check');
      return Response.json({status:state?.status||'pending',at:await storage.getAlarm(),reason:state?.reason});
     }
    }
    if(this.liveRole()==='mailbox'&&op.startsWith('alert/')&&issueText(op.slice(6))&&
       Date.now()>=due&&Date.now()<stop&&(await this.loadCutover())?.phase==='native'){
     return Response.json(await this.mail().backupFailure(op.slice(6)));
    }
    return new Response(null,{status:404});
   });
  }
 };
}
export const watchStatus=async env=>{
 if(Date.now()<due-86400000||Date.now()>=stop||!production(env))return;
 try{return await call(env,name,'status');}catch{return {status:'unavailable'};}
};
