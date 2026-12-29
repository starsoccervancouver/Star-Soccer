import {nativeBackupCron,nativeBackupRoute,storeLedgerBackup} from '../ledger-backup.mjs';
import {watchStatus} from '../backup-watch.mjs';
import {correctAttendance,stageIntake} from '../native-ledger-commands.mjs';
import {initializeLedger,ledgerQuery} from '../native-ledger.mjs';
import {checkCheckpoint,exportCheckpoint,importedCoachingNotes,restoreCheckpoint,validCheckpoint} from '../ledger-checkpoint.mjs';
import {draftHistoryFields,mailboxQueueHash,pendingLedgerWrites,rehearseMailboxRestore} from '../mailbox-cutover.mjs';
import {readMailboxQueue} from '../shared-ledger-queue.mjs';
import {checkSharedWorker,rehearsalName} from '../shared-worker-check.mjs';
import {authorizedSearchHq,readSearchHqLedger,searchHqLedgerPath} from '../search-hq-ledger.mjs';
import {createNativeWorkerRouting,usesNativeWriter} from '../native-worker-routing.mjs';
import {runWeeklyRsvp} from '../weekly-rsvp.mjs';
import {searchAutomationHistory} from '../automation-history.mjs';
import {durableSqliteStore} from './storage.mjs';
import {preview,catalogPath} from '../weekly-publication.mjs';
import {createCloudMail,gmailHost} from '../gmail-cloud.mjs';
import {serveCoachAssets} from './coach-assets.mjs';
import {initializeStore} from '../schema.mjs';
import {createService} from '../service.mjs';
import {createProductionHandler} from '../production-http.mjs';
import {createRosterReader} from '../airtable-roster.mjs';
import {MirrorError,createAirtableAdapter,projectOutbox} from '../airtable-adapter.mjs';
import {createPreferenceAdapter} from '../preference-adapter.mjs';
import {createAirtableTransport} from '../airtable-transport.mjs';
import {deferParentDetails,deferStudioInquiry,handleStudioLedger,studioLedgerPath} from '../studio-ledger.mjs';
import {createOwnerAuth} from '../owner-auth.mjs';
import {createOverviewCache,createRosterSnapshotStore} from '../owner-overview.mjs';
import {createCoachStore} from '../coach-store.mjs';
import {createCoachAuth} from '../coach-auth.mjs';
import {prepareAttendedVisit} from '../attendance-billing.mjs';
import {applyPassVisit,checkAutomaticPassVisit,previewPassVisits} from '../flexible-pass.mjs';
import {airtableClient} from '../gmail-ledger.mjs';
import {createBookingPayments} from '../booking-payments.mjs';
import {createSessionRoster} from '../coach-session-roster.mjs';
import {createDirectoryRecord} from '../directory-create.mjs';
import {addFamilyParentName,validateParentNameInput,saveFamilyContact} from '../family-parent-name.mjs';
import {addParentForUnlinkedPlayer} from '../unlinked-player-parent.mjs';
import {createPlayerFamilyWriter} from '../player-family-transfer.mjs';
import {CoachError} from '../coach-store.mjs';
import {createCoachAttendance} from '../coach-attendance.mjs';
import {createCoachHandler} from '../coach-http.mjs';
import {requestId,logFailure,mailConnectionError} from '../coach-diagnostics.mjs';
import {createCoachGoogleAuth} from '../coach-google-auth.mjs';
import {deploymentIdentity,STAR_SOCCER_ORIGIN} from '../deployment-config.mjs';
import {coachRevision,html,landing,css,parentJS,logo,coachDeskMark,overview,overviewCSS,overviewJS,emailPreview,emailPreviewJS,workspace,workspaceCSS,workspaceJS,groupsJS,viewsJS,viewsCSS,resourcesJS,resourcesCSS,profilesJS,profilesCSS,assessmentsJS,assessmentsCSS,goalsJS,navigationJS,foldersJS,foldersCSS,dictationJS,coachingJS,coachingCSS,sessionJS,sessionCSS,libraryJS,libraryCSS,plannerJS,tacticsJS,tacticsCSS,clubConfig,clubJS,passkeysJS,workspaceManropeFont,workspaceInstrumentSerifFont,workspaceManropeLicense,workspaceInstrumentSerifLicense} from './assets.generated.mjs';
// Public visual assets used by the unbundled workspace.
const fontBody=value=>Uint8Array.from(atob(value),character=>character.charCodeAt(0));
const workspaceVisualAssets={
 '/workspace/assets/assessments.js':{body:assessmentsJS,type:'text/javascript; charset=utf-8'},
 '/workspace/assets/assessments.css':{body:assessmentsCSS,type:'text/css; charset=utf-8'},
 '/workspace/assets/coach-desk-mark.svg':{body:coachDeskMark,type:'image/svg+xml'},
 '/workspace/assets/manrope.woff2':{body:fontBody(workspaceManropeFont),type:'font/woff2'},
 '/workspace/assets/instrument-serif.woff2':{body:fontBody(workspaceInstrumentSerifFont),type:'font/woff2'},
 '/workspace/assets/manrope-OFL.txt':{body:workspaceManropeLicense,type:'text/plain; charset=utf-8'},
 '/workspace/assets/instrument-serif-OFL.txt':{body:workspaceInstrumentSerifLicense,type:'text/plain; charset=utf-8'}
};
function coordinatorFailureCategory(error){
 const message=typeof error?.message==='string'?error.message:'';
 const daily=message.match(/exceeded allowed rows (written|read) in Durable Objects free tier/i);
 if(daily)return daily[1].toLowerCase()==='written'?'daily-writes':'daily-reads';
 if(/(?:exceed|limit|quota)/i.test(message)&&/(?:sqlite|storage|row|durable object|write)/i.test(message))return 'storage-limit';
 if(/(?:sqlite|sql_?error|no such table|no such column|database)/i.test(message))return 'sqlite-error';
 if(/(?:internal error|reset|overloaded|disconnected)/i.test(message))return 'runtime-unavailable';
 if(error instanceof SyntaxError)return 'invalid-json-or-syntax';
 if(error instanceof ReferenceError)return 'reference-error';
 if(error instanceof TypeError)return 'type-error';
 if(/^[A-Z_]{1,60}$/.test(message))return 'application-configuration';
 return 'unknown';
}
const disabled=()=>new Response(JSON.stringify({error:'attendance_service_not_activated',draftOnly:true}),{status:503,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex'}});
const configured=env=>env.ATTENDANCE_MODE==='live'&&env.LIVE_EMAIL_SENDS==='false'&&env.OWNER_APPROVED==='true'&&env.ADMIN_KEY&&env.COOKIE_KEY&&env.AIRTABLE_CONFIG;
const active=env=>configured(env)&&(usesNativeWriter(env)?env.LIVE_AIRTABLE_WRITES==='false':!!env.AIRTABLE_TOKEN);
export default {
 async scheduled(event,env){
  const verification=event.cron===env.NATIVE_LEDGER_BACKUP_VERIFY_CRON&&
   event.scheduledTime<Date.parse(env.NATIVE_LEDGER_BACKUP_VERIFY_UNTIL)&&
   Date.parse(env.NATIVE_LEDGER_BACKUP_VERIFY_UNTIL)-event.scheduledTime<=3600000;
  if(env.NATIVE_LEDGER_BACKUP!=='true'||event.cron!==nativeBackupCron&&!verification)return;
  try{
   const binding=env.ATTENDANCE_COORDINATOR;
   const result=await binding.get(binding.idFromName('private-gmail-ledger-v1')).fetch(
    'https://ledger-migration.internal'+nativeBackupRoute,{method:'POST',body:JSON.stringify({scheduledTime:event.scheduledTime})});
   if(!result.ok)throw Error('NATIVE_LEDGER_BACKUP_FAILED');
   console.log(JSON.stringify({event:'native_ledger_backup_verified',...await result.json()}));
  }catch{
   console.error('native_ledger_backup_failed');
   throw Error('NATIVE_LEDGER_BACKUP_FAILED');
  }
 },
 async fetch(request,env){
 if(!configured(env))return disabled();
 const url=new URL(request.url),legacyOrigin=env.COACH_ORIGIN||STAR_SOCCER_ORIGIN,main=env.COACH_MAIN_ORIGIN==='https://starsoccer.ca'&&env.COACH_MAIN_PATH==='/coachdesk';
 if(url.origin!==legacyOrigin&&(!main||url.origin!==env.COACH_MAIN_ORIGIN))return new Response(null,{status:404});
 if(url.origin===env.COACH_MAIN_ORIGIN&&url.pathname!=='/coachdesk'&&!url.pathname.startsWith('/coachdesk/'))return new Response(null,{status:404});
 if(url.origin===legacyOrigin&&(url.pathname==='/coachdesk'||url.pathname.startsWith('/coachdesk/')))return new Response(null,{status:404});
 if(url.origin===legacyOrigin&&[studioLedgerPath,searchHqLedgerPath].includes(url.pathname)){
  if(url.pathname===searchHqLedgerPath&&!authorizedSearchHq(request,env.SEARCH_HQ_LEDGER_READ_KEY))return new Response(null,{status:401,headers:{"Cache-Control":"no-store"}});
  const ledger=env.ATTENDANCE_COORDINATOR.get(env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1'));
  return ledger.fetch(request);
 }
 if(main&&url.origin===env.COACH_MAIN_ORIGIN&&url.pathname===catalogPath){
  if(request.method!=='GET'||url.search||!(request.headers.get('Authorization')||'').startsWith('Bearer '))return preview(request,env);
  const ledger=env.ATTENDANCE_COORDINATOR.get(env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1'));
  return ledger.fetch(request);
 }
 // Keep the new entry usable until Google has the exact new callback registered.
 if(url.origin===env.COACH_MAIN_ORIGIN&&env.COACH_MAIN_SIGNIN_READY!=='true'){
  if(['GET','HEAD'].includes(request.method)&&['/coachdesk','/coachdesk/'].includes(url.pathname)&&!url.search)return new Response(null,{status:302,headers:{Location:legacyOrigin+'/workspace','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex'}});
  return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
 }
 if(env.COACH_DASHBOARD_ENABLED==='true'){const file=serveCoachAssets(request);if(file)return file;}
 const id=env.ATTENDANCE_COORDINATOR.idFromName('single-private-writer-v1');return env.ATTENDANCE_COORDINATOR.get(id).fetch(request);
}};
export class AttendanceCoordinator{
 constructor(ctx,env){this.ctx=ctx;this.env=this.baseEnv=env;this.tail=Promise.resolve();this.store=durableSqliteStore(ctx.storage);}
 liveRole(){
  const binding=this.baseEnv.ATTENDANCE_COORDINATOR;
  if(!this.ctx.id||!binding?.idFromName)return null;
  if(binding.idFromName('single-private-writer-v1').toString()===this.ctx.id.toString())return 'coach';
  if(binding.idFromName('private-gmail-ledger-v1').toString()===this.ctx.id.toString())return 'mailbox';
  return null;
 }
 async loadCutover(){
  if(this.cutover===undefined&&this.liveRole())this.applyCutover(await this.ctx.storage.get('ledger-cutover')||null);
  return this.cutover;
 }
 applyCutover(state){
  this.cutover=state;
  this.env=state?.phase==='native'?{...this.baseEnv,LEDGER_DATA_PROVIDER:'native',LIVE_AIRTABLE_WRITES:'false'}:this.baseEnv;
  this.handler=this.coachHandler=this.mainCoachHandler=this.mailSync=this.nativeRouting=this.weeklyRsvp=undefined;
 }
 async saveCutover(state){
  if(state)await this.ctx.storage.put('ledger-cutover',state);
  else await this.ctx.storage.delete('ledger-cutover');
  this.applyCutover(state);
 }
 async cutoverPaused(state){
  if(state?.phase!=='paused')return false;
  if(Date.now()-state.pausedAt<300000)return true;
  if(this.liveRole()==='mailbox')return false;
  // An interrupted preparation expires. Once the writer is active, the
  // workspace stays paused until it can also use the native ledger.
  try{
   const binding=this.baseEnv.ATTENDANCE_COORDINATOR;
   const writer=binding.get(binding.idFromName('private-gmail-ledger-v1'));
   const result=await writer.fetch('https://ledger-migration.internal/cutover',{method:'POST',body:'{"action":"status"}'});
   return !result.ok||(await result.json()).phase!=='airtable';
  }catch{return true;}
 }
 schedule(action,displayRead=false,bookRead=false){
  // Payment preflight checks Airtable independently of read-only Books displays.
  if(bookRead)this.paymentStart??=this.tail;
  else this.paymentStart=null;
  const ready=displayRead?(this.displayStart??=this.tail):this.tail;
  if(!displayRead)this.displayStart=null;
  const run=ready.then(action),done=run.then(()=>{},()=>{});
  this.tail=displayRead?Promise.all([this.tail,done]).then(()=>{}):done;
  return run;
 }
 fetch(request){
  const url=new URL(request.url);
  const base=url.origin===this.env.COACH_MAIN_ORIGIN?'/coachdesk':
   url.origin===(this.env.COACH_ORIGIN||STAR_SOCCER_ORIGIN)?'/workspace':null;
  const route=base&&url.pathname.startsWith(base+'/api/')?url.pathname.slice(base.length+5):'';
  if(url.origin==='https://native-ledger.internal'&&url.pathname==='/v1/intake'){
   if(this.env.NATIVE_LEDGER_STAGE!=='true')return new Response(null,{status:404});
   return this.schedule(()=>stageIntake(request,this.nativeStore??=initializeLedger(this.store),this.env.NATIVE_INTAKE_KEY));
  }
  const get=request.method==='GET',post=request.method==='POST';
  const displayRead=!!this.handler&&(
   get&&(route==='desk'||route==='bootstrap'&&request.headers.get('X-Coach-Start')==='balances-first')||
   post&&route==='session-books'&&
    (request.headers.get('X-Coach-Refresh')==='unpaid'||request.headers.has('X-Coach-Balance')||request.headers.get('X-Coach-Books-View')==='payments'));
  const rosterMode=request.headers.get('X-Coach-Roster');
  const cachedRoster=get&&(route==='desk'||route==='bootstrap')&&rosterMode==='last-checked';
  const checkingRoster=get&&route==='desk'&&rosterMode==='refresh';
  const openingBalances=get&&route==='bootstrap'&&request.headers.get('X-Coach-Start')==='balances-first'&&
   request.headers.get('X-Coach-Overview')==='unpaid'&&request.headers.get('X-Coach-Desk')==='full';
  const snapshotRead=cachedRoster||checkingRoster||openingBalances||post&&route==='attendance/status';
  let run;
  if(snapshotRead&&this.openingAfterAcceptance){
   run=this.openingAfterAcceptance.promise.then(()=>this.handle(request));
  }else if(displayRead&&checkingRoster){
   // This read rechecks the signed-in account after loading. Let coaches keep marking
   // attendance while it runs. Regular writes still share the same ordered queue.
   run=(this.displayStart||this.tail).then(()=>this.handle(request));
  }else if(post&&(route==='booking-payment'||route==='attendance')){
   // Persist intent before waiting on earlier Airtable writes. Reopened rosters
   // can display it immediately, while the actual ledger writes stay in order.
   const gate=Promise.withResolvers(),previous=this.tail;
   const paymentBarrier=route==='booking-payment'&&this.paymentStart;
   const beforeWrite=paymentBarrier||previous;
   const beforeAcceptance=this.nextAcceptance?.promise||beforeWrite;
   this.displayStart=null;
   this.nextAcceptance=this.openingAfterAcceptance=gate;
   run=beforeAcceptance.then(()=>this.handle(request,()=>{
    gate.resolve();return beforeWrite;
   })).finally(()=>{
    gate.resolve();
    if(this.openingAfterAcceptance===gate)this.openingAfterAcceptance=null;
    if(this.nextAcceptance===gate)this.nextAcceptance=null;
   });
   const done=run.then(()=>{},()=>{});
   this.paymentStart=paymentBarrier?Promise.all([beforeWrite,done]).then(()=>{}):null;
   this.tail=Promise.all([previous,done]).then(()=>{});
   this.ctx.waitUntil?.(run.catch(()=>{}));
  }else{
   if(!displayRead)this.nextAcceptance=null;
   // Never take an early snapshot across a queued sign-out or permission change.
   if(!route||route==='logout'||route==='assign'||route==='users/save'||route.startsWith('auth/'))this.openingAfterAcceptance=null;
   run=this.schedule(()=>this.handle(request),displayRead,displayRead&&post&&route==='session-books');
  }
  return run.catch(error=>{
   const id=requestId(),failure=logFailure(error,id,'coordinator'),category=coordinatorFailureCategory(error);
   if(failure.code==='SERVICE_UNAVAILABLE')console.warn(JSON.stringify({
    event:'coach_coordinator_unavailable',requestId:id,stage:this.startupStage||'request',category
   }));
   // A storage failure before the OAuth handler must not strand the browser
   // on a JSON error page with a one-time Google code still in the address.
   if(failure.status===503&&get&&route==='auth/google/callback'){
    return new Response(null,{status:303,headers:{Location:base+'#google-interactive','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
   }
   if(failure.status===503&&route==='bootstrap'&&['daily-writes','daily-reads'].includes(category)){
    const now=Date.now(),resetAt=(Math.floor(now/86400000)+1)*86400000;
    return Response.json({error:'WORKSPACE_DAILY_LIMIT',requestId:id,retryable:true,resetAt,
     message:'Coach Desk has reached its daily database limit.'},{status:503,headers:{
      'Cache-Control':'no-store','X-Request-ID':id,'Retry-After':String(Math.ceil((resetAt-now)/1000))
     }});
   }
   return new Response(JSON.stringify({error:failure.code,message:'The workspace is temporarily unavailable. Please try again.',requestId:id,retryable:failure.retryable}),{status:failure.status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex','X-Request-ID':id}});
  });
 }
 nativeWriter(){
  if(!usesNativeWriter(this.env))return null;
  if(!this.nativeRouting){
   if(!this.store.get("SELECT name FROM sqlite_master WHERE type='table' AND name='ol_import'")||!this.store.get('SELECT hash FROM ol_import'))
    throw new CoachError('LEDGER_UNAVAILABLE',503);
   const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:clubConfig.timeZone}).format(new Date());
   const {preferenceFields,verifiedContacts,baseId}=JSON.parse(this.env.AIRTABLE_CONFIG);
   if(baseId&&this.store.get('SELECT base FROM ol_import')?.base!==baseId)
    throw new CoachError('LEDGER_SOURCE_MISMATCH',409);
   this.nativeRouting=createNativeWorkerRouting(this.store,today,{preferenceFields,verifiedContacts,baseId,
    readDeposit:input=>this.mail().readDeposit(input),
    readPaymentReviews:()=>this.ctx.storage.list({prefix:'owner-review:v1:payment:'})});
  }
  return this.nativeRouting;
 }
 mail(){
  const native=this.nativeWriter();
  return this.mailSync??=createCloudMail(this.ctx.storage,this.env,native?{
   nativeLedger:native.ledger,nativeEvent:native.mailboxEvent,nativeLink:native.link,
   onCampPlaced:()=>{
    // A retry can originate on the workspace coordinator. Never wait for
    // that coordinator to service a nested call while it waits on us.
    const binding=this.env.ATTENDANCE_COORDINATOR;
    const desk=binding.get(binding.idFromName('single-private-writer-v1'));
    this.ctx.waitUntil(desk.fetch('https://'+gmailHost+'/coach-roster-invalidate',{method:'POST',
     body:JSON.stringify({camp:true,baseId:native.ledger.baseId})}).then(response=>{
      if(!response.ok)throw Error('CAMP_ROSTER_REFRESH_FAILED');
     }));
   }
  }:undefined);
 }
 familyWriter(){
  if(!this.familyChanges){
   const db=this.familyContactsDb??=airtableClient(JSON.parse(this.env.AIRTABLE_CONFIG),this.env.AIRTABLE_TOKEN,createAirtableTransport());
   this.familyChanges=createPlayerFamilyWriter(db,this.store);
  }
  return this.familyChanges;
 }
 roster(){
  if(!this.rosterManager){
   const config=JSON.parse(this.env.AIRTABLE_CONFIG);
   const db=airtableClient(config,this.env.AIRTABLE_TOKEN,createAirtableTransport());
   const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:clubConfig.timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
   this.rosterManager=createSessionRoster({db,store:this.store,today,heldPlayers:()=>this.familyWriter().heldPlayers(),
    sessionRateField:config.baseId==='appnaG94HQpEaRios'?'Session rate CAD':null});
  }
  return this.rosterManager;
 }
 alarm(){
  return this.schedule(async()=>{
   const cutover=await this.loadCutover();
   if(await this.cutoverPaused(cutover)){
    await this.ctx.storage.setAlarm(Date.now()+60000);
    return;
   }
   if(!active(this.env)||!usesNativeWriter(this.env)&&this.env.LIVE_AIRTABLE_WRITES!=='true')return;
   if(await this.ctx.storage.get('weekly-rsvp-scheduler')){
    await this.ctx.storage.setAlarm(Date.now()+3600000);
    if(!this.handler)await this.handle(new Request(STAR_SOCCER_ORIGIN+'/health'));
    if(this.weeklyRsvp)await this.weeklyRsvp();
    return;
   }
   if(!await this.ctx.storage.get('roster-scheduler'))return this.mail().cycle();
   await this.ctx.storage.setAlarm(Date.now()+300000);
   const ledger=this.env.ATTENDANCE_COORDINATOR.get(this.env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1'));
   const response=await ledger.fetch('https://'+gmailHost+'/coach-roster-sync',{method:'POST',body:'{}'});
   if(!response.ok)throw Error('ROSTER_SYNC_FAILED');
   const result=await response.json();
   const workspace=this.env.ATTENDANCE_COORDINATOR.get(this.env.ATTENDANCE_COORDINATOR.idFromName('single-private-writer-v1'));
   await workspace.fetch('https://'+gmailHost+'/coach-roster-invalidate',{method:'POST',
    body:JSON.stringify({changed:result.added>0,issues:result.issues||[]})});
  });
 }
 async ledgerMaintenance(request){
  const fail=status=>new Response(null,{status});
  if(request.method!=='POST')return fail(405);
  const op=new URL(request.url).pathname,binding=this.env.ATTENDANCE_COORDINATOR;
  const named=name=>binding.idFromName(name).toString()===this.ctx.id.toString();
  if(op===nativeBackupRoute){
   if(this.env.NATIVE_LEDGER_BACKUP!=='true'||this.liveRole()!=='mailbox'||(await this.loadCutover())?.phase!=='native')return fail(404);
   const {scheduledTime}=await request.json();
   return Response.json(await storeLedgerBackup({db:this.store,storage:this.ctx.storage,
    bucket:this.env.NATIVE_LEDGER_BACKUPS,secret:this.env.NATIVE_LEDGER_BACKUP_KEY,scheduledTime}));
  }
  const key='operations-ledger-checkpoint';
  const requestObject=(instance,path,data)=>binding.get(binding.idFromName(instance))
   .fetch('https://ledger-migration.internal/'+path,{method:'POST',body:JSON.stringify(data)});
  if(op==='/cutover'){
   const role=this.liveRole();
   if(!role)return fail(403);
   const stored=await this.loadCutover();
   const state=stored?.phase==='paused'&&!await this.cutoverPaused(stored)?null:stored;
   const {action,token,id}=await request.json();
   if(action==='status')return Response.json({phase:state?.phase||'airtable',checkpoint:state?.checkpoint||null,pending:pendingLedgerWrites(this.store,role)});
   if(!/^[a-f0-9]{32}$/.test(token||''))return fail(400);
   if(action==='pause'){
    if(state&&!(state.token===token&&state.phase==='paused'))return fail(409);
    if(!state){
     if(Object.values(pendingLedgerWrites(this.store,role)).some(Boolean))return fail(409);
     await this.saveCutover({phase:'paused',token,pausedAt:Date.now()});
    }
    return Response.json({pausedAt:this.cutover.pausedAt});
   }
   if(!state||state.token!==token)return fail(409);
   if(action==='abort'&&state.phase==='paused'){
    if(role==='coach'){
     const mailbox=await requestObject('private-gmail-ledger-v1','cutover',{action:'status'});
     if(!mailbox.ok||(await mailbox.json()).phase==='native')return fail(409);
    }
    await this.saveCutover(null);
    return Response.json({phase:'airtable'});
   }
   if(action!=='enable'||!validCheckpoint(id))return fail(400);
   if(state.phase==='native')return state.checkpoint===id?Response.json({phase:'native',checkpoint:id}):fail(409);
   if(Object.values(pendingLedgerWrites(this.store,role)).some(Boolean))return fail(409);
   if(role==='mailbox'){
    if(state.checkpoint!==id||this.store.get('SELECT id FROM prepared_checkpoint WHERE slot=1')?.id!==id)return fail(409);
    checkCheckpoint(this.store,id);
   }else{
    const mailbox=await requestObject('private-gmail-ledger-v1','cutover',{action:'status'});
    if(!mailbox.ok)return fail(503);
    const writer=await mailbox.json();
    if(writer.phase!=='native'||writer.checkpoint!==id)return fail(409);
    if(this.store.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runtime_state'"))
     this.store.run("DELETE FROM runtime_state WHERE key='unpaid-overview'");
   }
   await this.saveCutover({...state,phase:'native',checkpoint:id});
   return Response.json({phase:'native',checkpoint:id});
  }
  if(op==='/handoff-status'){
   const role=named('single-private-writer-v1')?'coach':named('private-gmail-ledger-v1')?'mailbox':null;
   if(!role)return fail(403);
   return Response.json(pendingLedgerWrites(this.store,role));
  }
  if(op==='/prepare-writer'){
   const state=await this.loadCutover();
   if(!named('private-gmail-ledger-v1')||usesNativeWriter(this.env)||this.env.LIVE_AIRTABLE_WRITES!=='true')return fail(403);
   const {id,queueHash,token}=await request.json();
   if(!validCheckpoint(id)||!validCheckpoint(queueHash))return fail(400);
   const snapshot=await requestObject('operations-ledger-candidate-'+id,'copy-for-rehearsal',{id});
   if(!snapshot.ok)return fail(503);
   const copy=await snapshot.json(),entries=await readMailboxQueue(this.ctx.storage);
   if(mailboxQueueHash(entries)!==queueHash)return fail(409);
   const paused=await this.cutoverPaused(state);
   if(token&&(!paused||state.token!==token||Date.parse(copy.data[0]?.[0]?.[2])<state.pausedAt))return fail(409);
   if(paused&&!token)return fail(409);
   const prepared=restoreCheckpoint(this.store,copy,{prepareWriter:true});
   if(token)await this.saveCutover({...state,checkpoint:id});
   return Response.json({prepared,queueEntries:entries.length,pending:pendingLedgerWrites(this.store,'mailbox')});
  }
  if(op==='/shared-worker-relay'||op==='/shared-worker-check'){
   const input=await request.json();
   const {id,queueHash,role,probe}=input;
   if(!validCheckpoint(id)||!validCheckpoint(queueHash)||!/^[a-f0-9]{32}$/.test(probe||'')||
      !['coach','mailbox','studio'].includes(role))return fail(400);
   const target=rehearsalName(id,queueHash);
   if(op==='/shared-worker-relay'){
    if(!named(role==='coach'?'single-private-writer-v1':'private-gmail-ledger-v1'))return fail(403);
    return requestObject(target,'shared-worker-check',input);
   }
   if(!named(target))return fail(403);
   return Response.json(await checkSharedWorker(this.store,input));
  }
  if(op==='/mailbox-rehearse'){
   if(!named('private-gmail-ledger-v1'))return fail(403);
   await this.loadCutover();
   if(usesNativeWriter(this.env))return fail(409);
   const {id}=await request.json();
   if(!validCheckpoint(id)||!active(this.env))return fail(400);
   const ledger=airtableClient(JSON.parse(this.env.AIRTABLE_CONFIG),this.env.AIRTABLE_TOKEN,createAirtableTransport());
   const entries=await readMailboxQueue(this.ctx.storage);
   const queueHash=mailboxQueueHash(entries);
   const history=await ledger.list('draftLog',draftHistoryFields);
   const snapshot=await requestObject('operations-ledger-candidate-'+id,'copy-for-rehearsal',{id});
   if(!snapshot.ok)return fail(503);
   const copy=await snapshot.json();
   return requestObject(rehearsalName(id,queueHash),'verify-mailbox',{copy,entries,queueHash,history});
  }
  if(op==='/activate'||op==='/status'){
   if(!named('single-private-writer-v1'))return fail(403);
   this.store.run('CREATE TABLE IF NOT EXISTS runtime_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
   const current=this.store.get('SELECT value FROM runtime_state WHERE key=?',key)?.value||null;
   if(op==='/status')return Response.json({current});
   const {id,previous}=await request.json();
   if(!(id===null||validCheckpoint(id))||!(previous===null||validCheckpoint(previous)))return fail(400);
   const latest=this.store.get('SELECT value FROM runtime_state WHERE key=?',key)?.value||null;
   if(latest!==previous&&latest!==id)return fail(409);
   if(id)this.store.run('INSERT OR REPLACE INTO runtime_state(key,value) VALUES(?,?)',key,id);
   else this.store.run('DELETE FROM runtime_state WHERE key=?',key);
   this.ledgerCheckpoint=id;
   return Response.json({current:id});
  }
  const input=await request.json(),id=input?.id;
  if(op==='/verify-mailbox'){
   if(!validCheckpoint(input.copy?.id)||!validCheckpoint(input.queueHash)||
      !named(rehearsalName(input.copy.id,input.queueHash)))return fail(403);
   return Response.json(await rehearseMailboxRestore(this.store,input));
  }
  if(!validCheckpoint(id)||!['candidate','recovery'].some(slot=>named('operations-ledger-'+slot+'-'+id)))return fail(403);
  if(op==='/install')return Response.json(restoreCheckpoint(this.store,input));
  if(op==='/check')return Response.json(checkCheckpoint(this.store,id));
  if(op==='/copy-for-rehearsal'){
   checkCheckpoint(this.store,id);
   return Response.json(exportCheckpoint(this.store));
  }
  if(op==='/coaching-notes')return Response.json(importedCoachingNotes(this.store));
  if(op==='/query'){
   const imported=this.store.get('SELECT checked FROM ol_import');
   if(!imported)return fail(503);
   const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date(imported.checked));
   return Response.json({...ledgerQuery(this.store,{role:'owner'},input.input,day),checkpointChecked:imported.checked});
  }
  return fail(404);
 }
 async readCheckpoint(operation,input){
  const id=this.ledgerCheckpoint,binding=this.env.ATTENDANCE_COORDINATOR;
  const response=await binding.get(binding.idFromName('operations-ledger-candidate-'+id)).fetch('https://ledger-migration.internal/'+operation,{method:'POST',body:JSON.stringify({id,input})});
  if(!response.ok)throw new CoachError('LEDGER_UNAVAILABLE',503);
  return response.json();
 }
 async handle(request,writeAccepted){
  if(new URL(request.url).origin==='https://ledger-migration.internal')return this.ledgerMaintenance(request);
  if(await this.cutoverPaused(await this.loadCutover()))return disabled();
  if(!active(this.env))return disabled();
  const url=new URL(request.url);
  if(url.origin===this.env.COACH_MAIN_ORIGIN&&url.pathname===catalogPath){
   return preview(request,this.env,undefined,undefined,usesNativeWriter(this.env)?
    (table,fields)=>this.nativeWriter().ledger.list(table,fields):undefined);
  }
  if(url.origin===(this.env.COACH_ORIGIN||STAR_SOCCER_ORIGIN)&&url.pathname===searchHqLedgerPath){
   return readSearchHqLedger(request,this.env.SEARCH_HQ_LEDGER_READ_KEY,()=>this.nativeWriter());
  }
  if(url.origin===(this.env.COACH_ORIGIN||STAR_SOCCER_ORIGIN)&&url.pathname===studioLedgerPath){
   this.startupStage='studio-connection';
   const native=this.nativeWriter();
   return handleStudioLedger(request,this.env,undefined,(config,token)=>airtableClient(config,token,createAirtableTransport()),
    body=>deferStudioInquiry(this.ctx.storage,body),{...this.mail().parentNotes,queue:entry=>deferParentDetails(this.ctx.storage,entry)},this.mail().studioDrafts,this.mail().studioReplies,
    native?{run:native.studio,records:native.ledger,writes:true,correspondence:true}:undefined);
  }
  if(url.hostname===gmailHost){
   if(request.method!=='POST'||!usesNativeWriter(this.env)&&this.env.LIVE_AIRTABLE_WRITES!=='true')return disabled();
   const operation=new URL(request.url).pathname.slice(1);
   const mailbox=usesNativeWriter(this.env)&&this.env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1').toString()===this.ctx.id?.toString();
   const native=mailbox?this.nativeWriter():null;
   if(native?.handles(operation)){
    try{
     const payload=await request.json();
     if(operation==='coach-roster-add'&&payload.input?.mode==='permanent')await this.scheduleRoster();
     return Response.json(await native.call(operation,payload));
    }
    catch(error){return Response.json({error:error instanceof CoachError||error instanceof MirrorError?error.code:'LEDGER_UNAVAILABLE',
     ...(error.candidates?{candidates:error.candidates}:{}),...(error.issues?{issues:error.issues}:{}),
     ...(typeof error.currentStatus==='string'?{currentStatus:error.currentStatus}:{})},
    {status:error instanceof CoachError?error.status:503});}
   }
   if(usesNativeWriter(this.env)&&!mailbox&&!['coach-roster-schedule','coach-roster-invalidate'].includes(operation))return disabled();
   if(operation==='family-transfer-active'){
    const {playerId}=await request.json();
    return Response.json({active:this.familyWriter().active(playerId)});
   }
   if(['family-parent-name','family-player-link','directory-create','family-contact'].includes(operation)){
    try{
     const {input}=await request.json();
     const db=this.familyContactsDb??=airtableClient(JSON.parse(this.env.AIRTABLE_CONFIG),this.env.AIRTABLE_TOKEN,createAirtableTransport());
     if(operation==='family-contact')return Response.json(await saveFamilyContact(db,input));
     if(operation==='directory-create')return Response.json(await createDirectoryRecord(db,input));
     if(operation==='family-player-link')return Response.json(await this.familyWriter().change(input));
     const validated=validateParentNameInput(input);
     if(validated.playerId){
      const {id,name,changed}=await addParentForUnlinkedPlayer(db,validated);
      return Response.json({family:{id,name},changed});
     }
     return Response.json(await addFamilyParentName(db,validated));
    }catch(error){
     if(!(error instanceof CoachError))return Response.json({error:operation==='family-player-link'?'FAMILY_LINK_UNAVAILABLE':operation==='directory-create'?'DIRECTORY_CREATE_UNAVAILABLE':operation==='family-contact'?'FAMILY_CONTACT_UNAVAILABLE':'FAMILY_NAME_UNAVAILABLE'},{status:503});
     return Response.json({error:error.code,...(error.code==='PARENT_FAMILY_CHOICE_REQUIRED'?{candidates:error.candidates}:{}),
      ...(error.issues && {issues:error.issues}),...(error.pendingMove && {pendingMove:error.pendingMove})},{status:error.status});
    }
   }
   if(operation==='coach-roster-schedule'){
    await this.ctx.storage.put('roster-scheduler',true);
    await this.ctx.storage.setAlarm(Date.now()+60000);
    return Response.json({scheduled:true});
   }
   if(operation==='coach-roster-invalidate'){
    const update=await request.json(),next=JSON.stringify(update.issues||[]);
    if(update.camp){
     const config=JSON.parse(this.env.AIRTABLE_CONFIG);
     if(this.liveRole()!=='coach'||!usesNativeWriter(this.env)||!config.baseId||config.baseId!==update.baseId)return disabled();
     if(this.invalidateRoster)this.invalidateRoster({keepLastChecked:false});
     else createRosterSnapshotStore(this.store,{...config,native:true}).clear();
     return Response.json({invalidated:true});
    }
    this.store.run('CREATE TABLE IF NOT EXISTS runtime_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    const previous=this.store.get("SELECT value FROM runtime_state WHERE key='coach-roster-issues'")?.value;
    if(previous!==next)this.store.run("INSERT OR REPLACE INTO runtime_state(key,value) VALUES('coach-roster-issues',?)",next);
    if(update.changed||previous!==next)this.invalidateRoster?.({keepLastChecked:true});
    return Response.json({invalidated:true});
   }
   if(['coach-roster-options','coach-roster-add','coach-roster-sync'].includes(operation)){
    try{
     const {actor,input}=await request.json();
     if(operation==='coach-roster-add'&&input?.mode==='permanent')await this.scheduleRoster();
     const result=operation==='coach-roster-options'?await this.roster().options(input.sessionId):
      operation==='coach-roster-add'?await this.roster().add(actor,input):await this.roster().sync();
     return Response.json(result);
    }catch(error){return Response.json({error:error instanceof CoachError?error.code:'ROSTER_UNAVAILABLE'},{status:error instanceof CoachError?error.status:503});}
   }
   if(['record-booking-payment','pending-booking-payments','receipt-allocation-options'].includes(operation)){
    try{
     if(!this.bookingPayments){
      const config=JSON.parse(this.env.AIRTABLE_CONFIG),fetchFn=createAirtableTransport({overlapReads:true}),timeZone=clubConfig.timeZone;
      const db=airtableClient(config,this.env.AIRTABLE_TOKEN,fetchFn);
      const reader=createRosterReader({baseId:config.baseId,token:this.env.AIRTABLE_TOKEN,tableMap:config.tables,fetchFn,timeZone});
      this.bookingPayments=createBookingPayments({store:this.store,db,books:reader.paymentBooks,today:()=>new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())});
     }
     if(operation==='pending-booking-payments')return Response.json(this.bookingPayments.pending());
     const {actor,input}=await request.json();
     if(operation==='receipt-allocation-options')return Response.json(await this.bookingPayments.allocationOptions(input));
     this.familyWriter().guardPayment(input);
     return Response.json(await this.bookingPayments.save(actor,input));
    }catch(error){return Response.json({error:error instanceof CoachError?error.code:'PAYMENT_PENDING'},{status:error instanceof CoachError?error.status:503});}
   }
   try{return Response.json(await this.mail().handle(operation,await request.json()));}
   catch(error){
    return Response.json({error:mailConnectionError(error)},{status:400});
   }
  }
  if(!this.handler){
   this.startupStage='storage-schema';
   initializeStore(this.store);this.store.run('CREATE TABLE IF NOT EXISTS runtime_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
   this.startupStage='service-configuration';
   const env=this.env,config=JSON.parse(env.AIRTABLE_CONFIG),identity=deploymentIdentity(env),origin=identity.origin,airtableFetch=createAirtableTransport();
   // Reusable deployments expose the coach workspace only. Parent messages and
   // payment/program copy need their own club review before those routes can be reused.
   this.coachOnly=origin!==STAR_SOCCER_ORIGIN||env.COACH_DESK_ONLY==='true';
   this.service=createService({store:this.store,origin,approvedOrigin:origin,mode:'live',activation:{ownerApproved:true,exclusiveWriter:config.exclusiveWriter===true,draftOnly:true,handoffEvidence:config.handoffEvidence}});
   const summaryStore={
    read:()=>{
     const saved=JSON.parse(this.store.get("SELECT value FROM runtime_state WHERE key='unpaid-overview'")?.value||'null');
     return saved?.version===3?saved:null;
    },
    save:value=>this.store.run("INSERT OR REPLACE INTO runtime_state(key,value) VALUES('unpaid-overview',?)",JSON.stringify({...value,version:3})),
    clear:()=>this.store.run("DELETE FROM runtime_state WHERE key='unpaid-overview'")
   };
   const native=usesNativeWriter(env);
   const ledgerCall=async(operation,payload={})=>{
    const target=env.ATTENDANCE_COORDINATOR.get(env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1'));
    const response=await target.fetch('https://'+gmailHost+'/'+operation,{method:'POST',body:JSON.stringify(payload)});
    const value=await response.json();
    if(!response.ok)throw Object.assign(new CoachError(value.error,response.status),
     {candidates:value.candidates,issues:value.issues,currentStatus:value.currentStatus});
    return value;
   };
   const reader=createRosterReader({baseId:config.baseId,token:env.AIRTABLE_TOKEN,tableMap:config.tables,summaryStore,timeZone:clubConfig.timeZone,verifiedContacts:config.verifiedContacts||{},fetchFn:airtableFetch,
    ...(native?{nativeRead:(table,fields,ids,filter)=>ledgerCall('ledger-rows',{table,fields,ids,filter})}:{})});
   const adapter=native?{dryRun:false,async deliver(event){
    try{return await ledgerCall('rsvp-project',{event});}
    catch(error){throw new MirrorError(error.code||'LEDGER_UNAVAILABLE');}
   }}:createAirtableAdapter({baseId:config.baseId,tableId:config.tables.attendance,fields:config.rsvpFields,token:env.AIRTABLE_TOKEN,fetchFn:airtableFetch,dryRun:env.LIVE_AIRTABLE_WRITES!=='true',exclusiveWriter:config.exclusiveWriter,approval:config.approval});
   const preference=native?{deliver:(event,targets)=>ledgerCall('rsvp-opt-out',{event,targets})}:
    createPreferenceAdapter({baseId:config.baseId,tableId:config.tables.enrollments,fields:config.preferenceFields,token:env.AIRTABLE_TOKEN,fetchFn:airtableFetch,enabled:env.LIVE_AIRTABLE_WRITES==='true'&&config.approval?.ownerApproved===true&&config.approval?.scope==='attendance-rsvp-only'&&config.approval?.baseId===config.baseId&&config.approval?.tableId===config.tables.attendance&&Date.parse(config.approval?.approvedAt)<=Date.now()&&Date.parse(config.approval?.expiresAt)>Date.now()});
   const refreshRoster=async(sessionId)=>{const revision=Number(this.store.get("SELECT value FROM runtime_state WHERE key='revision'")?.value||0)+1;const data=await reader.read(revision,sessionId);this.service.importRoster(data.snapshot);this.service.seedHistory(data.history);this.store.run("INSERT INTO runtime_state VALUES('revision',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",String(revision));this.store.run("INSERT INTO runtime_state VALUES('preferenceTargets',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify([...new Map([...JSON.parse(this.store.get("SELECT value FROM runtime_state WHERE key='preferenceTargets'")?.value||'[]'),...data.preferences].map(t=>[t.enrollmentId,t])).values()]));return data.snapshot;};
   const flush=async()=>{await projectOutbox({service:this.service,adapter});const targets=JSON.parse(this.store.get("SELECT value FROM runtime_state WHERE key='preferenceTargets'")?.value||'[]');for(const event of this.service.listPreferences()){try{if((await preference.deliver(event,targets)).delivered)this.service.markPreferenceDelivered(event.event_id);}catch{/* Durable preference remains pending for manual recovery. */}}return {pending:this.service.listOutbox().length+this.service.listPreferences().length};};
   const ownerAuth=createOwnerAuth({store:this.store});
   const overviewCache=createOverviewCache(native?()=>ledgerCall('ledger-roster',{baseId:config.baseId}):()=>reader.overview(),
    Date.now,createRosterSnapshotStore(this.store,{...config,native}));
   this.invalidateRoster=options=>{overviewCache.invalidate(options);reader.sessionBooks.invalidate(options);reader.familyLedger.invalidateDirectory();};
   const ownerData=async({refresh=false,lastChecked=false}={})=>{
    const snapshot=await overviewCache.read({refresh,lastChecked});
    const issues=JSON.parse(this.store.get("SELECT value FROM runtime_state WHERE key='coach-roster-issues'")?.value||'[]');
    const sessions=snapshot.sessions.map(session=>({...session,issues:[...session.issues,...issues.filter(issue=>issue.sessionId===session.id)]}));
    const pendingAttendanceSync=env.COACH_DASHBOARD_ENABLED==='true'?Number(this.store.get("SELECT COUNT(*) AS total FROM coach_attendance_commands WHERE state='pending'")?.total||0):0;
    return {...snapshot,sessions,attendanceWritesEnabled:native||env.LIVE_AIRTABLE_WRITES==='true',pendingAttendanceSync,pendingSync:this.service.listOutbox().length+this.service.listPreferences().length+pendingAttendanceSync};
   };
   this.startupStage='coach-services';
   const coachEnabled=env.COACH_DASHBOARD_ENABLED==='true';let coachAuth=null;
   if(coachEnabled){const coaches=createCoachStore({store:this.store,ownerEmail:identity.ownerEmail,ownerName:identity.ownerName});coachAuth=createCoachAuth({store:this.store,coaches,origin,rpName:clubConfig.name+' Coach Desk'});
    const billingDb=native?null:airtableClient(config,env.AIRTABLE_TOKEN,airtableFetch);
    const automationHistory=native?
     (query,actor,record)=>ledgerCall('ledger-automation-history',{query,actor,record,baseId:config.baseId}):
     config.baseId==='appnaG94HQpEaRios'?query=>searchAutomationHistory(billingDb,query):null;
    const campChange=native?async(actor,input)=>{
     try{return await ledgerCall('camp-change',{actor,input});}
     finally{if(input.preview)this.invalidateRoster({keepLastChecked:false});}
    }:null;
    const bookOutcome=native?async(decision,bookingId,attendanceId)=>{
     try{return await ledgerCall('books-outcome',{actor:coaches.actor(identity.ownerEmail),input:{decision,bookingId,attendanceId}});}
     finally{this.invalidateRoster();}
    }:this.coachOnly||env.LIVE_AIRTABLE_WRITES!=='true'?null:async(decision,bookingId,attendanceId)=>{
     try{
      if(decision==='Cancelled')await billingDb.save('bookings',{'Booking status':'Cancelled'},{id:bookingId});
      else await billingDb.save('attendance',{'Attendance status':'Absent'},{id:attendanceId});
     }finally{this.invalidateRoster();}
    };
    const liveWeeklyBilling=!this.coachOnly && env.LIVE_AIRTABLE_WRITES==='true' &&
      config.baseId==='appnaG94HQpEaRios' && config.tables.attendance==='tbliDdm4ZHEtbZM31';
    const prepareVisit=this.coachOnly?undefined:async(input,session)=>{
      const key='family-transfer:'+input.playerId;
      if(this.store.get('SELECT key FROM runtime_state WHERE key=?',key)){
       if((await bookingPayments('family-transfer-active',{playerId:input.playerId})).active)throw new CoachError('FAMILY_TRANSFER_IN_PROGRESS',409);
       this.store.run('DELETE FROM runtime_state WHERE key=?',key);
      }
      return prepareAttendedVisit(billingDb,input,session,{
       holdWeeklyCharge:liveWeeklyBilling, checkPassVisit:liveWeeklyBilling?checkAutomaticPassVisit:undefined
      });
    };
    // Both owner use and attendance go through this coordinator's serialized write queue.
    const passVisits=native?async(action,input,actor)=>{
     try{return await ledgerCall('pass-visit',{actor:actor||coaches.actor(identity.ownerEmail),action,input});}
     finally{if(action==='apply')this.invalidateRoster();}
    }:liveWeeklyBilling?async(action,input,actor)=>{
      if (action==='preview') return previewPassVisits(billingDb,input);
      if (action!=='apply' || actor?.role!=='owner') throw new CoachError('ACCESS_DENIED',403);
      try { return await applyPassVisit(billingDb,input,{actor}); }
      finally { this.invalidateRoster(); }
    }:null;
    const attendance=native?{save:(actor,input)=>ledgerCall('attendance-save',{actor,input})}:
     createCoachAttendance({store:this.store,coaches,prepareVisit,writesEnabled:env.LIVE_AIRTABLE_WRITES==='true',timeZone:clubConfig.timeZone,baseId:config.baseId,tableId:config.tables.attendance,token:env.AIRTABLE_TOKEN,...(config.coachAttendanceFields?{fieldMap:config.coachAttendanceFields}:{}),fetchFn:airtableFetch});
    const legacyNotes=async()=>{if(native)return ledgerCall('ledger-coaching-notes');if(this.ledgerCheckpoint)return this.readCheckpoint('coaching-notes');const table=config.tables.coachingNotes||'Player Coaching Notes';if(typeof table!=='string'||!table.trim()||table.length>100)throw Error('INVALID_COACH_NOTES_TARGET');const url=new URL('https://api.airtable.com/v0/'+config.baseId+'/'+encodeURIComponent(table));const names=['Player profile','Technical notes','Game intelligence notes','Physical & coordination notes','Confidence & teamwork notes','Next coaching priority','Session-specific observation'];for(const name of names)url.searchParams.append('fields[]',name);let offset,rows=[],seen=new Set();do{if(seen.has(offset))throw Error('AIRTABLE_OFFSET_REPEAT');seen.add(offset);if(offset)url.searchParams.set('offset',offset);const r=await airtableFetch(url,{headers:{Authorization:'Bearer '+env.AIRTABLE_TOKEN},redirect:'manual',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('AIRTABLE_READ_FAILED');const body=await r.json();rows.push(...body.records);offset=body.offset;if(rows.length>10000)throw Error('AIRTABLE_PAGE_LIMIT');}while(offset);return rows.filter(r=>names.slice(1).some(k=>r.fields[k])).map(r=>({id:r.id,title:r.fields['Player profile'],fields:Object.fromEntries(names.slice(1).map(k=>[k,r.fields[k]||'']))}));};
      const gmailSync=!this.coachOnly&&(native||env.LIVE_AIRTABLE_WRITES==='true')&&env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET?async(op,payload={})=>{
      const target=env.ATTENDANCE_COORDINATOR.get(env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1'));
      const response=await target.fetch('https://'+gmailHost+'/'+op,{method:'POST',body:JSON.stringify(payload)});
      const value=await response.json();if(!response.ok)throw Error(value.error);
      if(op==='status'||op==='owner-workflows'){
       const summary=await this.ctx.storage.get('weekly-rsvp-summary')||null;
       if(op==='status')value.weeklyRsvp=summary;
       if(op==='status'&&native&&this.liveRole()==='coach')value.restoreCheck=await watchStatus(env);
       if(op==='owner-workflows')value.coachRevision=coachRevision;
       if(op==='owner-workflows'&&(summary?.error||summary?.needsReview))value.items.push({group:'Sessions',title:'Weekly RSVP reminders need review',action:summary.error||('Review the dated roster: '+(summary.issues||[]).map(i=>i.code).join(', ')),link:'https://starsoccer.ca/coachdesk#view=sessions'});
      }
      return value;
     }:null;
   const retryCampPlacement=gmailSync&&native?payload=>gmailSync('retry-camp-placement',payload):null;
   if(gmailSync&&config.baseId==='appnaG94HQpEaRios'){
    this.weeklyRsvp=async()=>{
     const date=new Intl.DateTimeFormat('en-CA',{timeZone:clubConfig.timeZone}).format(new Date());
     const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:clubConfig.timeZone,hour:'2-digit',hourCycle:'h23'}).format(new Date()));
     const previous=await this.ctx.storage.get('weekly-rsvp-summary');
     if(hour<9||previous?.date===date&&previous.issues&&!previous.error)return;
     try{
      const db=native?{list:(table,fields)=>ledgerCall('ledger-rows',{table,fields})}:billingDb;
      const report=await runWeeklyRsvp({db,refresh:refreshRoster,service:this.service,store:this.store,contacts:config.verifiedContacts||{},writeDraft:mail=>gmailSync('weekly-rsvp-draft',mail)});
      await this.ctx.storage.put('weekly-rsvp-summary',{date,...report});
     }catch{await this.ctx.storage.put('weekly-rsvp-summary',{date,error:'Check roster access'});}
    };
    if(!await this.ctx.storage.get('weekly-rsvp-scheduler')||!(await this.ctx.storage.get('weekly-rsvp-summary'))?.issues){
     await this.ctx.storage.setAlarm(Date.now()+1000);
     await this.ctx.storage.put('weekly-rsvp-scheduler',true);
    }
   }
   const bookingPayments=native?async(operation,payload={})=>ledgerCall(operation,{...payload,...(payload.actor?{actor:coaches.actor(payload.actor)}:{})}):
    !this.coachOnly&&env.LIVE_AIRTABLE_WRITES==='true'?async(operation,payload={})=>{
    const ledger=env.ATTENDANCE_COORDINATOR.get(env.ATTENDANCE_COORDINATOR.idFromName('private-gmail-ledger-v1'));
    const response=await ledger.fetch('https://'+gmailHost+'/'+operation,{method:'POST',body:JSON.stringify(payload)});
    const result=await response.json();
    if(!response.ok){
     const error=new CoachError(result.error,response.status);
     if(operation==='family-parent-name'&&error.code==='PARENT_FAMILY_CHOICE_REQUIRED')error.candidates=result.candidates;
     if(operation==='family-player-link'){
      if(result.issues)error.issues=result.issues;
      if(result.pendingMove)error.pendingMove=result.pendingMove;
     }
     throw error;
    }
    return result;
   }:null;
   const sessionRoster=native||!this.coachOnly&&env.LIVE_AIRTABLE_WRITES==='true'?bookingPayments:null;
   const familyWriter=operation=>bookingPayments?async(actor,input)=>{
    const move=operation==='family-player-link'&&input.familyId&&input.expectedFamilyId;
    const key='family-transfer:'+input.playerId;
    if(move)this.store.run("INSERT OR REPLACE INTO runtime_state(key,value) VALUES(?,'1')",key);
    try{
     const result=await bookingPayments(operation,{actor,input});
     if(move)this.store.run('DELETE FROM runtime_state WHERE key=?',key);
     return result;
    }finally{
     // A replay can follow a committed change with a lost response. Never
     // offer the pre-edit family or its old review after this operation.
     this.invalidateRoster({keepLastChecked:false});
    }
   }:null;
   const familyParentName=familyWriter('family-parent-name'),familyPlayerLink=familyWriter('family-player-link');
   const directoryCreate=familyWriter('directory-create'),familyContact=familyWriter('family-contact');
   const parentReportEmail=gmailSync?payload=>gmailSync('parent-report-email-draft',payload):null;
   const findParentReportEmail=gmailSync?payload=>gmailSync('parent-report-email-draft-status',payload):null;
   const familyFollowups=gmailSync?preview=>gmailSync(preview?'preview-family-followups':'family-followups'):null;
   const attention=gmailSync?payload=>gmailSync('attention',payload):null;
   const saveOwnerDecision=gmailSync?payload=>gmailSync('owner-review-decision',payload):null;
   const readOwnerWorkflows=gmailSync?payload=>gmailSync('owner-workflows',payload):null;
   this.ledgerCheckpoint=this.store.get("SELECT value FROM runtime_state WHERE key='operations-ledger-checkpoint'")?.value||null;
   const stage=env.NATIVE_LEDGER_STAGE==='true';
   const ledgerReady=()=>native?'native':!!this.ledgerCheckpoint||stage;
   const nativeLedger=async(actor,input)=>{
    if(actor.role!=='owner')throw new CoachError('OWNER_ONLY',403);
    if(native)return ledgerCall('ledger-query',{actor,input,baseId:config.baseId});
    if(this.ledgerCheckpoint)return this.readCheckpoint('query',input);
    if(!stage)throw new CoachError('NOT_FOUND',404);
    return ledgerQuery(this.nativeStore??=initializeLedger(this.store),actor,input,new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver'}).format(new Date()));
   };
   const ledgerCorrection=stage?(actor,input)=>correctAttendance(this.nativeStore??=initializeLedger(this.store),actor,input):null;
   this.coachHandler=createCoachHandler({campChange,retryCampPlacement,nativeLedger,ledgerReady,ledgerCorrection,coaches,passVisits,parentReportEmail,findParentReportEmail,automationHistory,readOwnerWorkflows,saveOwnerDecision,timeZone:clubConfig.timeZone,attention,familyFollowups,auth:coachAuth,origin,googleAuth:env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET?createCoachGoogleAuth({store:this.store,coaches,auth:coachAuth,origin,clientId:env.GOOGLE_CLIENT_ID,clientSecret:env.GOOGLE_CLIENT_SECRET}):null,cookieKey:env.COOKIE_KEY,overview:ownerData,familyLedger:reader.familyLedger,sessionBooks:reader.sessionBooks,booksExport:native?(actor,input)=>ledgerCall('books-csv',{actor,input}):null,bookingPayments,sessionRoster,familyParentName,familyPlayerLink,directoryCreate,familyContact,bookOutcome,attendance,legacyNotes,updateAttendance:overviewCache.updateAttendance,assets:{...workspaceVisualAssets,'/workspace/assets/views.js':{body:viewsJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/views.css':{body:viewsCSS,type:'text/css; charset=utf-8'},'/workspace/assets/groups.js':{body:groupsJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/resources.js':{body:resourcesJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/resources.css':{body:resourcesCSS,type:'text/css; charset=utf-8'},'/workspace/assets/navigation.js':{body:navigationJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/goals.js':{body:goalsJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/profiles.js':{body:profilesJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/profiles.css':{body:profilesCSS,type:'text/css; charset=utf-8'},'/workspace/assets/folders.js':{body:foldersJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/folders.css':{body:foldersCSS,type:'text/css; charset=utf-8'},'/workspace/assets/club-config.js':{body:clubJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/library.js':{body:libraryJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/library.css':{body:libraryCSS,type:'text/css; charset=utf-8'},'/workspace/assets/planner.js':{body:plannerJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/tactics.js':{body:tacticsJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/tactics.css':{body:tacticsCSS,type:'text/css; charset=utf-8'},'/workspace/assets/session.js':{body:sessionJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/session.css':{body:sessionCSS,type:'text/css; charset=utf-8'},'/workspace/assets/dictation.js':{body:dictationJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/coaching.js':{body:coachingJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/coaching.css':{body:coachingCSS,type:'text/css; charset=utf-8'},'/workspace':{body:workspace,type:'text/html; charset=utf-8'},'/workspace/':{body:workspace,type:'text/html; charset=utf-8'},'/workspace/assets/workspace.css':{body:workspaceCSS,type:'text/css; charset=utf-8'},'/workspace/assets/workspace.js':{body:workspaceJS,type:'text/javascript; charset=utf-8'},'/workspace/assets/passkeys.js':{body:passkeysJS,type:'text/javascript; charset=utf-8'}}});
    if(env.COACH_MAIN_ORIGIN==='https://starsoccer.ca'&&env.COACH_MAIN_PATH==='/coachdesk'&&env.COACH_MAIN_SIGNIN_READY==='true'){
     const mainOrigin=env.COACH_MAIN_ORIGIN,basePath=env.COACH_MAIN_PATH,mainAuth=createCoachAuth({store:this.store,coaches,origin:mainOrigin,basePath,rpName:clubConfig.name+' Coach Desk'});
     this.mainCoachHandler=createCoachHandler({campChange,nativeLedger,ledgerReady,ledgerCorrection,coaches,passVisits,parentReportEmail,findParentReportEmail,automationHistory,readOwnerWorkflows,saveOwnerDecision,timeZone:clubConfig.timeZone,attention,familyFollowups,gmailSync,auth:mainAuth,origin:mainOrigin,basePath,googleAuth:env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET?createCoachGoogleAuth({store:this.store,coaches,auth:mainAuth,origin:mainOrigin,basePath,clientId:env.GOOGLE_CLIENT_ID,clientSecret:env.GOOGLE_CLIENT_SECRET}):null,cookieKey:env.COOKIE_KEY,overview:ownerData,familyLedger:reader.familyLedger,sessionBooks:reader.sessionBooks,booksExport:native?(actor,input)=>ledgerCall('books-csv',{actor,input}):null,bookingPayments,sessionRoster,familyParentName,familyPlayerLink,directoryCreate,familyContact,bookOutcome,attendance,legacyNotes,updateAttendance:overviewCache.updateAttendance,assets:{}});
    }
   }
   this.startupStage='request-handler';
   const liveHTML=html.replace(/<p class="demo-note">[\s\S]*?<\/p>/,'');
   this.handler=createProductionHandler({service:this.service,origin,adminKey:env.ADMIN_KEY,cookieKey:env.COOKIE_KEY,refreshRoster,flush,ownerAuth,ownerData,legacyOwnerEnabled:!coachEnabled,coachBootstrap:coachAuth?()=>coachAuth.bootstrapOwner():null,assets:{'/email-preview':{body:emailPreview,type:'text/html; charset=utf-8'},'/assets/email-preview.js':{body:emailPreviewJS,type:'text/javascript; charset=utf-8'},'/overview':{body:overview,type:'text/html; charset=utf-8'},'/assets/overview.css':{body:overviewCSS,type:'text/css; charset=utf-8'},'/assets/overview.js':{body:overviewJS,type:'text/javascript; charset=utf-8'},'/':{body:landing,type:'text/html; charset=utf-8'},'/respond':{body:liveHTML,type:'text/html; charset=utf-8'},'/assets/app.css':{body:css,type:'text/css; charset=utf-8'},'/assets/parent.js':{body:parentJS,type:'text/javascript; charset=utf-8'},'/assets/logo.svg':{body:logo,type:'image/svg+xml'}}});
  }
  this.startupStage=null;
  if(this.mainCoachHandler&&new URL(request.url).origin===this.env.COACH_MAIN_ORIGIN)return this.mainCoachHandler(request,writeAccepted);
  if(this.coachHandler&&new URL(request.url).pathname.startsWith('/workspace'))return this.coachHandler(request,writeAccepted);
  if(this.coachOnly&&!['/assets/app.css','/assets/logo.svg'].includes(new URL(request.url).pathname))return new Response(null,{status:new URL(request.url).pathname==='/'?303:404,headers:{...(new URL(request.url).pathname==='/'?{Location:'/workspace'}:{}),'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
  return this.handler(request);
 }
 async scheduleRoster(){
  const binding=this.env.ATTENDANCE_COORDINATOR;
  const timer=binding.get(binding.idFromName('coach-roster-scheduler-v1'));
  const response=await timer.fetch('https://'+gmailHost+'/coach-roster-schedule',{method:'POST',body:'{}'});
  if(!response.ok)throw Error('ROSTER_SCHEDULE_FAILED');
 }
}
