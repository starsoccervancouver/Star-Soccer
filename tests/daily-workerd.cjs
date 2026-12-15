// Local two-club rehearsal for the full desk on the Cloudflare SQLite runtime.
// The probe is bundled only in memory and never added to the release entry.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {resolve}=require('node:path');
const {build}=require('esbuild');
const {Miniflare,convertV4MiniflareOptions}=require('miniflare');
const {snapshot,rec,msg}=require('./daily-payment-fixture.cjs');
const {secret}=require('./starter-fixture.cjs');
const root=resolve(__dirname,'..');
const probe=`
import entry,{AttendanceCoordinator} from './outputs/daily-dry/production-worker.js';
import {importSnapshot} from './private-attendance/native-ledger.mjs';
import {createCoachStore} from './private-attendance/coach-store.mjs';
import {createCoachAuth} from './private-attendance/coach-auth.mjs';

export default {
 scheduled(event,env){return entry.scheduled(event,env);},
 fetch(request,env){
  const path=new URL(request.url).pathname;
  if(['/__test/ledger','/__test/staff','/__test/totals'].includes(path)){
   const ns=env.ATTENDANCE_COORDINATOR;
   const key=path==='/__test/staff'?'single-private-writer-v1':'private-gmail-ledger-v1';
   return ns.get(ns.idFromName(key)).fetch(request);
  }
  return entry.fetch(request,env);
 }
};
export class LocalCoordinator extends AttendanceCoordinator {
 async fetch(request){
  const path=new URL(request.url).pathname;
  if(path==='/__test/ledger'){
   importSnapshot(this.store,await request.json());
   await this.ctx.storage.put('ledger-cutover',{phase:'native'});
   await this.ctx.storage.put('mail-drafts:lock:Confirmation:fixture',{draftId:'fixture-draft'});
   return Response.json({installed:true});
  }
  if(path==='/__test/staff'){
   const {COACH_OWNER_EMAIL:ownerEmail,COACH_OWNER_NAME:ownerName,COACH_ORIGIN:origin}=this.env;
   const coaches=createCoachStore({store:this.store,ownerName,ownerEmail});
   const auth=createCoachAuth({store:this.store,coaches,origin});
   const coach=ownerEmail.replace('owner@','coach@'),owner=coaches.actor(ownerEmail);
   coaches.saveUser(owner,{email:coach,name:'Fixture coach',role:'coach'});
   coaches.assign(owner,{email:coach,sessionId:'${rec(7)}',assigned:true});
   return Response.json({owner:auth.createVerifiedSession(ownerEmail),coach:auth.createVerifiedSession(coach)});
  }
  if(path==='/__test/totals'){
   const count=kind=>this.store.get('SELECT count(*) n FROM ol_record WHERE kind=?',kind).n;
   const balances=await this.nativeWriter().ledger.list('bookings',['Balance CAD']);
   return Response.json({payments:count('Payments'),parts:count('Payment Allocations'),drafts:count('Email Draft Log'),
    intake:count('Email Intake'),edits:this.store.get("SELECT count(*) n FROM ol_event WHERE action='family-contact-updated'").n,
    balances:balances.sort((a,b)=>a.id.localeCompare(b.id)).map(row=>row.fields['Balance CAD'])});
  }
  return super.fetch(request);
 }
}`;

async function start(script,club){
 const host=club.toLowerCase()+'.test',origin='https://desk.'+host,seed=snapshot(club);
 seed.tables.find(t=>t.name==='Families').fields.push(...['Email','Phone','Roster verified email'].map(name=>({id:name,name,type:'singleLineText'})));
 // Use the deployment's ID format so the real configuration checks run.
 // Two separate namespaces, keys and buckets. Both emulate the one supported
 // full-desk schema. The independent academy backup format is tested separately.
 seed.base='appnaG94HQpEaRios';
 const backupKey=secret();
 const ids=new Map(seed.tables.map((table,i)=>[table.name,'tbl'+String(i+1).padStart(14,'0')]));
 for(const table of seed.tables){
  table.id=ids.get(table.name);
  for(const field of table.fields)if(field.config?.linkedTableId)
   field.config.linkedTableId=ids.get(field.config.linkedTableId);
 }
 const config={baseId:seed.base,tables:{families:ids.get('Families'),players:ids.get('Players'),bookings:ids.get('Bookings'),
  sessions:ids.get('Dated Attendance (internal)'),attendance:ids.get('Attendance'),registrations:ids.get('Website Registrations'),
  enrollments:'tbl00000000000099',payments:ids.get('Payments'),allocations:ids.get('Payment Allocations'),
  intake:ids.get('Email Intake'),draftLog:ids.get('Email Draft Log')},exclusiveWriter:true,handoffEvidence:'isolated fixture'};
 let outbound=0;
 const runtime=new Miniflare(convertV4MiniflareOptions({
  cf:false,host:'127.0.0.1',modules:true,script,compatibilityDate:'2026-10-28',compatibilityFlags:['nodejs_compat'],logRequests:false,
  durableObjects:{ATTENDANCE_COORDINATOR:{className:'LocalCoordinator',useSQLite:true}},
  r2Buckets:{NATIVE_LEDGER_BACKUPS:'fixture-'+club.toLowerCase()},
  bindings:{ATTENDANCE_MODE:'live',OWNER_APPROVED:'true',LIVE_EMAIL_SENDS:'false',LIVE_AIRTABLE_WRITES:'false',
   NATIVE_LEDGER_BACKUP:'true',NATIVE_LEDGER_BACKUP_KEY:backupKey,
   LEDGER_DATA_PROVIDER:'native',ADMIN_KEY:secret(),COOKIE_KEY:secret(),COACH_DASHBOARD_ENABLED:'true',
   COACH_ORIGIN:origin,COACH_OWNER_EMAIL:'owner@'+host,COACH_OWNER_NAME:'Fixture owner',AIRTABLE_CONFIG:JSON.stringify(config)},
  outboundService:()=>{outbound++;throw Error('Network blocked');}
 }));
 async function request(path,body,user,status=200){
  const response=await runtime.dispatchFetch(origin+path,{method:body?'POST':'GET',
   headers:{origin,'Content-Type':'application/json','X-Coach-Roster':'last-checked',
    ...(user?{Cookie:'__Host-ss_staff='+user.token,'X-CSRF-Token':user.csrf}:{})},body:body?JSON.stringify(body):undefined});
  assert.equal(response.status,status,club+' '+path+' returned '+response.status+' instead of '+status);
  return response.json();
 }
 try{
  await request('/__test/ledger',seed);
  const {owner,coach}=await request('/__test/staff');
  const api=(path,body,user=owner,status=200)=>request('/workspace/api/'+path,body,user,status);
  return {api,owner,coach,club,host,backupKey,runtime,totals:()=>request('/__test/totals'),outbound:()=>outbound,close:()=>runtime.dispose()};
 }catch(error){await runtime.dispose();throw error;}
}

async function recover(app,other){
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {restoreLedgerBackup,nativeBackupCron}=await import('../private-attendance/ledger-backup.mjs');
 const {createSharedLedgerQueue}=await import('../private-attendance/shared-ledger-queue.mjs');
 const {createNativeWorkerRouting}=await import('../private-attendance/native-worker-routing.mjs');
 const {nativeFamilyContacts}=await import('../private-attendance/native-family-contact.mjs');
 const worker=await app.runtime.getWorker(),bucket=await app.runtime.getR2Bucket('NATIVE_LEDGER_BACKUPS');
 const scheduledTime=new Date(),sendEvent=cron=>worker.scheduled({cron,scheduledTime});
 await sendEvent('1 0 * * *');
 assert.equal((await bucket.list()).objects.length,0);
 let bytes;
 for(let i=0;i<2;i++){
  assert.equal((await sendEvent(nativeBackupCron)).outcome,'ok');
  const {objects}=await bucket.list();
  assert.equal(objects.length,1);
  const stored=Buffer.from(await (await bucket.get(objects[0].key)).arrayBuffer());
  if(i)assert(stored.equals(bytes),'The second capture must leave the encrypted object unchanged');
  bytes=stored;
 }
 const db=openStore(),secret=app.backupKey;
 try{
  await assert.rejects(restoreLedgerBackup({db,bytes,secret:other.backupKey}));
  const result=await restoreLedgerBackup({db,bytes,secret});
  assert.equal(result.queueEntries,1);
  await assert.rejects(restoreLedgerBackup({db,bytes,secret}));
  const queue=createSharedLedgerQueue(db);
  assert.deepEqual(await queue.get('mail-drafts:lock:Confirmation:fixture'),{draftId:'fixture-draft'});
  const actor={role:'owner'},contact=nativeFamilyContacts(db).read(actor,rec(1));
  assert.equal(contact.email,'family@'+app.host);
  const router=createNativeWorkerRouting(db,()=>scheduledTime.toISOString().slice(0,10));
  const rows=await router.ledger.list('bookings',['Balance CAD']);
  assert.deepEqual(rows.sort((a,b)=>a.id.localeCompare(b.id)).map(r=>r.fields['Balance CAD']),[0,30]);
  const count=kind=>db.get('SELECT count(*) n FROM ol_record WHERE kind=?',kind).n;
  assert.deepEqual(['Bookings','Attendance','Payments','Payment Allocations','Email Draft Log','Email Intake'].map(count),[2,2,1,1,2,2]);
  const history=await router.call('ledger-automation-history',{actor,record:{kind:'payments',id:rec(9)}});
  assert.equal(history.total,1);
  assert.match(history.results[0].lines.join(' '),/Resolved.*fully allocated.*receipt sent/);
 }finally{db.close();}
}

async function run(){
 const {outputFiles}=await build({absWorkingDir:root,write:false,platform:'node',bundle:true,format:'esm',minify:true,
  stdin:{contents:probe,resolveDir:root}});
 const stores=[];
 try{
  for(const name of ['Pine','Lake'])stores.push(await start(outputFiles[0].text,name));
  const untouched={payments:1,parts:0,drafts:2,intake:2,edits:0,balances:[30,30]};
  for(const app of stores){
   const other=stores.find(s=>s!==app),{api,owner,coach,club,host}=app;
   assert.deepEqual(await app.totals(),untouched);
   await api('desk',undefined,other.owner,401);
   const initial=await api('desk');
   assert.equal(initial.nativeLedgerLive,true);
   assert.equal(initial.sessions.length,2);
   assert(initial.sessions[0].issues.some(i=>i.reason==='Parent email missing'));
   assert.equal((await api('desk')).rosterLastChecked,true);
   const restricted=await api('desk',undefined,coach);
   assert.deepEqual(restricted.sessions.map(s=>s.id),[rec(7)]);
   assert.deepEqual(restricted.sessions[0].issues,[]);
   const expected={name:club+' Guardian',email:'',phone:''};
   const edit={familyId:rec(1),playerId:rec(2),expected,contact:{...expected,email:'family@'+host}};
   await api('family-contact',edit,coach,403);
   await api('family-contact',edit);
   await api('family-contact',edit);
   const refreshed=await api('desk');
   assert(!refreshed.sessions.some(s=>s.issues.some(i=>i.reason==='Parent email missing')));
   assert(refreshed.sessions[0].issues.some(i=>i.reason==='Parent email verification not recorded'));
   const search={kind:'Payments',view:'list',search:expected.name};
   await api('v1/ledger/query',search,coach,403);
   assert.equal((await api('v1/ledger/query',search)).items.length,1);
   assert.equal((await api('v1/ledger/query',{...search,search:other.club})).items.length,0);
   const receipt={familyId:rec(1),receiptId:rec(9)};
   const options=await api('receipt-allocation-options',receipt);
   assert.equal(options.unappliedCents,3000);
   const input={...receipt,id:randomUUID(),unappliedCents:3000,items:[{bookingId:rec(3),dueCents:3000,applyCents:3000}]};
   await api('booking-payment',input,coach,403);
   for(let i=0;i<2;i++)assert.equal((await api('booking-payment',input,owner)).saved,true);
   const record={kind:'payments',id:receipt.receiptId};
   await api('automation-history',record,coach,403);
   const history=await api('automation-history',record);
   assert.equal(history.total,1);
   assert.match(history.results[0].lines.join(' '),/Resolved.*fully allocated.*receipt sent/);
   assert.deepEqual(history.results[0].links.map(x=>x.id),[msg(1),msg(4)]);
   assert.deepEqual(await app.totals(),{...untouched,parts:1,edits:1,balances:[0,30]});
   await recover(app,other);
   assert.equal(app.outbound(),0);
   console.log('PASS',club,'native desk and mailbox coordinators, role and club isolation, contact, search, allocation, replay, history, scheduled R2 recovery, zero outbound requests');
  }
 }finally{for(const store of stores)await store.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
