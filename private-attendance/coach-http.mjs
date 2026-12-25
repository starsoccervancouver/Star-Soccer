import {rosterReviewKey} from './owner-overview.mjs';
import {inquiryHtml} from './coach-inquiry-view.mjs';
import {coachMailbox} from './coach-mailboxes.mjs';
import {assessmentMessages,changedAssessmentBookings} from './coach-assessments.mjs';
import {matchLogFields,matchLogMessages} from './coach-match-log.mjs';
import {confirmedPayerBalance,isUnpaidSession,payerDueCents,paymentHistoryRows,recentPaymentRows,samePayer,unpaidSessionRows} from './session-books.mjs';
import {createHash,randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {deny} from './coach-store.mjs';
import {campRetryTarget} from './automation-history.mjs';
import {validateBookingPayment} from './booking-payments.mjs';
import {validateAttendanceCommand} from './coach-attendance.mjs';
import {validateDirectoryCreate} from './directory-create.mjs';
import {validateParentNameInput,validateFamilyContact} from './family-parent-name.mjs';
import {validatePlayerFamilyLink} from './unlinked-player-parent.mjs';
import {requestId,logFailure,mailConnectionError} from './coach-diagnostics.mjs';
import {validateWorkspaceOrigin} from './deployment-config.mjs';
import {validateCoachPath,normalizeCoachPath,coachReturnFragment} from './coach-path.mjs';
import {googleReturnSeconds} from './coach-google-auth.mjs';
import {createOperationsPreview,previewCookie} from './operations-preview.mjs';
function bookReviewKey(row){
 if(row.status!=='review'||!(row.bookingId||row.attendanceId||row.paymentId||row.familyId))return null;
 return createHash('sha256').update(JSON.stringify([row.scope,row.bookingId,row.attendanceId,row.paymentId,row.familyId,
  row.playerId,row.reviewReason,row.reviewBalance,row.amountUnapplied,row.attendanceStatus,row.reviewEvidence])).digest('hex');
}
function rosterProfileLabels(sessions,wanted){
 const labels=new Map();
 const newest=[...sessions].sort((a,b)=>(b.date||'').localeCompare(a.date||'')||(b.time||'').localeCompare(a.time||''));
 for(const session of newest)for(const player of session.players||[]){
  if(!wanted.has(player.playerId))continue;
  const previous=labels.get(player.playerId);
  labels.set(player.playerId,{
   name:previous?.name||player.name||'',
   context:previous?.context||player.guardianName||session.label||session.location||''
  });
 }
 return labels;
}
const random=()=>randomBytes(32).toString('base64url');
const same=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y);};
const cookie=(request,name)=>request.headers.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Strict-Transport-Security':'max-age=31536000','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",'Permissions-Policy':'publickey-credentials-create=(self), publickey-credentials-get=(self), camera=(), microphone=(self), geolocation=()'};
export function createCoachHandler({coaches,auth,cookieKey,overview,familyLedger,nativeLedger=null,campChange=null,ledgerReady=()=>!!nativeLedger,ledgerCorrection=null,sessionBooks=null,booksExport=null,bookingPayments=null,sessionRoster=null,familyParentName=null,familyContact=null,familyPlayerLink=null,directoryCreate=null,bookOutcome=null,passVisits=null,automationHistory=null,readOwnerWorkflows=null,saveOwnerDecision=null,gmailSync=null,retryCampPlacement=gmailSync&&(payload=>gmailSync('retry-camp-placement',payload)),parentReportEmail=null,findParentReportEmail=null,attention=null,familyFollowups=null,attendance,origin='https://attendance.starsoccer.ca',basePath='/workspace',timeZone='America/Vancouver',googleAuth=null,updateAttendance=()=>{},legacyNotes=async()=>[],assets,clock=()=>Date.now()}){
 origin=validateWorkspaceOrigin(origin);basePath=validateCoachPath(basePath);
 const preview = origin==='https://starsoccer.ca' && basePath==='/coachdesk' && googleAuth
   ? createOperationsPreview({cookieKey,origin,coaches,overview,familyLedger,clock}) : null;
 const sign=v=>createHmac('sha256',cookieKey).update(v).digest('base64url'),rates=new Map();
 const returnName='__Host-ss_google_return';
 const returnCookie=value=>returnName+'='+(value||'')+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+(value?googleReturnSeconds:0);
 const forgetGoogle=response=>{
  response.headers.append('Set-Cookie',returnCookie(null));
  return response;
 };

 function currentSession(raw,initial){
  const fresh=auth.session(raw);
  if(!fresh || fresh.actor.email!==initial.actor.email || fresh.actor.sessionVersion!==initial.actor.sessionVersion)deny('SIGN_IN_REQUIRED',401);
  return fresh;
 }
 async function deletedProfiles(raw,signed){
  const actor=()=>currentSession(raw,signed).actor;
  const rows=coaches.deletedPlayerProfiles(actor());
  const missing=new Set(rows.filter(row=>!row.name).map(row=>row.id));
  if(missing.size){
   const {sessions}=await overview({});
   const labels=rosterProfileLabels(sessions,missing);
   if([...missing].some(id=>!labels.get(id)?.name)){
    coaches.requireFamilyAccess(actor());
    for(const player of await familyLedger.registeredPlayers()){
     if(missing.has(player.id)&&!labels.get(player.id)?.name)labels.set(player.id,{name:player.name,familyId:player.familyId});
    }
   }
   for(const row of rows)Object.assign(row,labels.get(row.id));
  }
  const families=[...new Set(rows.filter(row=>row.familyId&&!row.context).map(row=>row.familyId))];
  if(families.length&&familyLedger?.familyLabels){
   coaches.requireFamilyAccess(actor());
   // Family names supplement the player name; keep recovery available during a ledger outage.
   const labels=await familyLedger.familyLabels(families).catch(()=>new Map());
   for(const row of rows)if(!row.context)row.context=labels.get(row.familyId);
  }
  // A second staff member may have restored or deleted a profile while labels were loading.
  const enriched=new Map(rows.map(row=>[row.id,row]));
  const current=missing.size||families.length?coaches.deletedPlayerProfiles(actor()):rows;
  return current.map(row=>{
   const previous=enriched.get(row.id),label=previous?.removalKey===row.removalKey?previous:row;
   return {id:row.id,name:label.name||'',context:label.context||'',removedBy:row.removedBy,removedAt:row.removedAt,removalKey:row.removalKey};
  });
 }
 async function readDesk(raw,initial,{refresh=false,lastChecked=false,full=true}={}){
  let roster,session;
  // Recheck even on an upstream failure so an expired sign-in cannot retain the previous roster.
  try{
   const options={refresh,...(lastChecked?{lastChecked:true}:{})};
   roster=await (coaches.programmes?overview(options,initial.actor):overview(options));
  }
  finally{session=currentSession(raw,initial);}
  const {actor}=session;
  const data=coaches.scope(actor,roster);
  if(actor.role==='owner'){
   data.reviewSnoozes=coaches.reviewSnoozes(actor);
   data.sessions=data.sessions.map(session=>({...session,issues:(session.issues||[]).map(issue=>({...issue,reviewKey:rosterReviewKey(session,issue)}))}));
  }
  const pending=coaches.pendingAttendance?.(actor,data.sessions);
  if(pending?.length)data.pendingAttendance=pending;
  if(!full)return data;
  const ledgerMode=actor.role==='owner'&&ledgerReady();
  return {...data,
   ...(ledgerMode?{nativeLedgerAvailable:true,...(ledgerMode==='native'?{nativeLedgerLive:true}:{})}:{}),
   ...(automationHistory&&actor.role==='owner'?{automationHistoryAvailable:true}:{}),
   ...(retryCampPlacement&&automationHistory&&ledgerMode==='native'?{campPlacementRetryAvailable:true}:{}),
   ...(familyFollowups&&data.profile.role==='owner'?{familyFollowupsAvailable:true}:{}),
   ...(sessionBooks&&(data.profile.role==='owner'||data.profile.role==='admin'&&data.profile.familyAccess===true)?{booksAvailable:true}:{}),
   ...(booksExport&&actor.role==='owner'?{booksExportAvailable:true}:{}),
   ...(bookingPayments&&data.profile.role==='owner'?{paymentRecordingAvailable:true}:{}),
   ...(sessionRoster&&data.profile.role==='owner'?{rosterEditingAvailable:true}:{}),
   ...(attention&&(data.profile.familyAccess||coachMailbox(actor))?{attentionAvailable:true}:{}),
   ...(attention&&coachMailbox(actor)?{personalInquiryInbox:true}:{}),
   ...(gmailSync&&data.profile.role==='owner'?{gmailSyncAvailable:true}:{}),
   notes:coaches.notes(data.profile),tasks:coaches.tasks(data.profile)};
 }

 // Opt-in lets older clients keep receiving their complete bundled workspace.
 function balanceOpening(request,actor){
  if(!actor||!sessionBooks||request.headers.get('X-Coach-Overview')!=='unpaid'||
     request.headers.get('X-Coach-Start')!=='balances-first'||
     !(actor.role==='owner'||actor.role==='admin'&&actor.familyAccess))return null;
  coaches.requireFamilyAccess(actor);
  const paymentRecordingAvailable=!!bookingPayments&&actor.role==='owner';
  const pending=paymentRecordingAvailable?coaches.pendingPayments(actor):[];
  // A missing or unreadable saved summary falls back to a fresh Books read.
  try{
   const snapshot=sessionBooks.lastUnpaid?.();
   if(Array.isArray(snapshot?.rows)&&Number.isFinite(snapshot.checkedAt))return {balanceSnapshot:pending.length?{...snapshot,pendingPayments:pending}:snapshot,paymentRecordingAvailable};
  }catch{}
  return {balanceSnapshot:pending.length?{rows:[],pendingPayments:pending}:null,paymentRecordingAvailable};
 }
 function pendingForOverview(actor,ledger){
  if(actor.role!=='owner'||!bookingPayments)return [];
  const pending=new Map(ledger.map(p=>[p.id,p]));
  for(const p of coaches.pendingPayments(actor))pending.set(p.id,p);
  return [...pending.values()];
 }
 function checkedPaymentBalances(actor,checking,report){
  if(!checking.length)return {};
  const paymentBalances=checking.map(payer=>({id:payer.id,...confirmedPayerBalance(report.rows,payer)}));
  for(const {id} of checking)coaches.forgetPayment(actor,id);
  return {paymentBalances};
 }
 async function openingDesk(request,raw,signed){
  const actor=signed.actor;
  const rosterMode=request.headers.get('X-Coach-Roster');
  if(rosterMode==='last-checked'||rosterMode==='refresh')return readDesk(raw,signed,{lastChecked:rosterMode==='last-checked',refresh:rosterMode==='refresh'});
  if(request.headers.get('X-Coach-Overview')!=='unpaid'||!sessionBooks||
    !(actor.role==='owner'||actor.role==='admin'&&actor.familyAccess))return readDesk(raw,signed);
  coaches.requireFamilyAccess(actor);
  async function balances(){
   const summary=sessionBooks.lastUnpaid?.();
   const [result,pendingPayments]=await Promise.all([
    summary||sessionBooks({unpaid:true}).then(report=>({rows:unpaidSessionRows(report),recentPayments:recentPaymentRows(report.receipts),checkedAt:report.checkedAt??clock()})),
    actor.role==='owner'&&bookingPayments?bookingPayments('pending-booking-payments'):[]
   ]);
   return {...result,pendingPayments:pendingForOverview(actor,pendingPayments),refresh:!!summary};
  }
  const [desk,unpaid]=await Promise.all([readDesk(raw,signed),balances().catch(()=>null)]);
  const current=currentSession(raw,signed).actor;
  coaches.requireFamilyAccess(current);
  return unpaid&&desk.booksAvailable?{...desk,unpaid}:desk;
 }

 function anon(request){const raw=cookie(request,'__Host-ss_coach_browser');if(!raw)return null;const p=raw.split('.');if(p.length!==3||!/^\d{13}$/.test(p[1])||+p[1]<=clock()||+p[1]>clock()+1800000||!/^[A-Za-z0-9_-]{43}$/.test(p[0])||!same(p[2],sign('staff-browser:'+p[0]+'.'+p[1])))return null;return {browser:p[0],csrf:sign('staff-csrf:'+raw)};}
 async function parseBody(request,allowed){if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))deny('INVALID_CONTENT_TYPE',415);const reader=request.body?.getReader();if(!reader)deny('INVALID_REQUEST',400);const parts=[];let size=0;for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>64000){await reader.cancel();deny('REQUEST_TOO_LARGE',413);}parts.push(value);}let v;try{v=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{deny('INVALID_JSON',400);}if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))deny('INVALID_REQUEST',400);return v;}
 return async (request,writeAccepted)=>{
  let recheck;
  const body=coaches.programmes?async (req,keys)=>{
   const input=await parseBody(req,keys);
   // Staff may lose access while a slow phone is still uploading a change.
   recheck?.();
   return input;
  }:parseBody;
  const id=requestId();
  const json=(status,body,extra={})=>{
   const payload=status>=400 && Object.hasOwn(assessmentMessages,body?.error) ? {...body,message:assessmentMessages[body.error]} : body;
   return new Response(JSON.stringify(payload),{status,headers:{...headers,'Content-Type':'application/json','X-Request-ID':id,...extra}});
  };
  try{
  const url=new URL(request.url),path=normalizeCoachPath(url.pathname,basePath),isGoogleCallback=path==='/workspace/api/auth/google/callback';if(url.origin!==origin||!path||url.search&&!isGoogleCallback)deny('NOT_FOUND',404);
  const ip=request.headers.get('CF-Connecting-IP')||'unknown',now=clock(),old=rates.get(ip),rate=old&&now-old.at<60000?old:{at:now,count:0};rate.count++;if(path.startsWith('/workspace/api/auth/'))rate.auth=(rate.auth||0)+1;rates.set(ip,rate);for(const [key,r]of rates)if(now-r.at>=60000)rates.delete(key);if(rate.count>100||(rate.auth||0)>20||rates.size>5000)deny('RATE_LIMITED',429);
  if(path==='/workspace/operations-preview'||path==='/workspace/operations-preview/sign-in'){
   if(!preview)deny('NOT_FOUND',404);
   if(request.method!=='GET')deny('METHOD_NOT_ALLOWED',405);
   if(path.endsWith('/sign-in')){
    if(request.headers.get('sec-fetch-site')==='cross-site')deny('ACCESS_DENIED',403);
    if((rate.previewStarts=(rate.previewStarts||0)+1)>5)deny('RATE_LIMITED',429);
    const browser=random(),flow=await googleAuth.start({browser,operationsPreview:true});
    return new Response(null,{status:303,headers:{...headers,Location:flow.url,'Set-Cookie':'__Host-ss_preview_flow='+browser+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600'}});
   }
   const owner=preview.authenticate(cookie(request,previewCookie));
   if(owner)return json(200,await preview.read(owner));
   const login='<!doctype html><html lang="en"><meta charset="utf-8"><title>Coach Desk operations preview</title><h1>Coach Desk operations preview</h1><p>Sign in with the linked Owner Google account to read rosters and family balances for 30 minutes.</p><a href="/coachdesk/operations-preview/sign-in">Sign in for read-only access</a></html>';
   return new Response(login,{status:401,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
  }
  if(isGoogleCallback&&url.searchParams.get('state')?.startsWith('preview.')){
   if(!preview||request.method!=='GET')deny('NOT_FOUND',404);
   if(url.search.length>16000||url.searchParams.getAll('state').length!==1||url.searchParams.getAll('code').length!==1||url.searchParams.has('error'))deny('GOOGLE_SIGN_IN_FAILED',401);
   const {previewOwner}=await googleAuth.finish({state:url.searchParams.get('state'),code:url.searchParams.get('code'),browser:cookie(request,'__Host-ss_preview_flow')});
   const h=new Headers({...headers,Location:basePath+'/operations-preview'});
   h.append('Set-Cookie','__Host-ss_preview_flow=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
   h.append('Set-Cookie',preview.issue(previewOwner));
   return new Response(null,{status:303,headers:h});
  }
  if(isGoogleCallback&&url.searchParams.get('state')?.startsWith('ledger.')){
   if(!gmailSync||request.method!=='GET')deny('NOT_FOUND',404);
   let outcome='cancelled';
   if(!url.searchParams.has('error')){
    try{await gmailSync('finish',{state:url.searchParams.get('state'),code:url.searchParams.get('code'),browser:cookie(request,'__Host-ss_mail_consent')});outcome='connected';}
    catch(error){outcome=mailConnectionError(error);}
   }
   return new Response(null,{status:303,headers:{...headers,Location:basePath+'#view=settings&gmail='+outcome,'Set-Cookie':'__Host-ss_mail_consent=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'}});
  }
  if(isGoogleCallback){
   if(!googleAuth||request.method!=='GET')deny('NOT_FOUND',404);
   const cleared='__Host-ss_google_flow=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
   const state=url.searchParams.get('state');
   const callbackHeaders=fragment=>{
    const h=new Headers({...headers,Location:basePath+fragment});
    h.append('Set-Cookie',cleared);
    return h;
   };
   try{
    const allowed=['state','code','scope','authuser','prompt','hd','error','error_description','iss'];
    if([...url.searchParams.keys()].some(k=>!allowed.includes(k)||url.searchParams.getAll(k).length!==1)||url.search.length>16000)deny('GOOGLE_CALLBACK_QUERY_REJECTED',401);
    const flow={state,browser:cookie(request,'__Host-ss_google_flow'),resume:cookie(request,returnName)};
    if(url.searchParams.has('error')){
     if(!state?.startsWith('auto.')||url.searchParams.has('code'))deny('GOOGLE_CALLBACK_QUERY_REJECTED',401);
     const route=coachReturnFragment(googleAuth.cancelResume?.(flow));
     return forgetGoogle(new Response(null,{status:303,headers:callbackHeaders(route||'#google-interactive')}));
    }
    const result=await googleAuth.finish({...flow,code:url.searchParams.get('code')});
    const h=callbackHeaders(coachReturnFragment(result.returnFragment));
    h.append('Set-Cookie','__Host-ss_staff='+result.token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200');
    h.append('Set-Cookie',returnCookie(result.googleReturn));
    return new Response(null,{status:303,headers:h});
   }catch(e){
    const automatic=state?.startsWith('auto.');
    if(!automatic||!url.searchParams.has('error'))logFailure(e,id,'google-signin');
    const h=callbackHeaders(automatic?'#google-interactive':'#google-error');
    h.set('X-Request-ID',id);
    return forgetGoogle(new Response(null,{status:303,headers:h}));
   }
  }
  if(request.method==='GET'&&assets[path])return new Response(assets[path].body,{headers:{...headers,'Content-Type':assets[path].type}});
  if(!path.startsWith('/workspace/api/'))deny('NOT_FOUND',404);
  const raw=cookie(request,'__Host-ss_staff'),signed=auth.session(raw),a=anon(request);
  const fullDesk=request.headers.get('X-Coach-Desk')==='full';
  if(path==='/workspace/api/bootstrap'&&request.method==='GET'){
   let browser=a,extra={};if(!browser){const payload=random()+'.'+(clock()+1800000),value=payload+'.'+sign('staff-browser:'+payload);browser={browser:payload.split('.')[0],csrf:sign('staff-csrf:'+value)};extra={'Set-Cookie':'__Host-ss_coach_browser='+value+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=1800'};}
   let session=signed,desk;
   const opening=fullDesk?balanceOpening(request,signed?.actor):null;
   if(signed && fullDesk && !opening){
    try{desk=await openingDesk(request,raw,signed);}
    catch(error){
     // A usable sign-in can recover a temporary roster failure with the ordinary desk request.
     session=currentSession(raw,signed);
     logFailure(error,id,'desk-prefetch');
    }
   }
   const resumeGoogle=!session&&googleAuth?.canResume?.(cookie(request,returnName));
   return json(200,{profile:desk?.profile||session?.actor||null,csrfToken:session?.csrf||browser.csrf,googleEnabled:!!googleAuth,draftOnly:true,...(resumeGoogle?{resumeGoogle:true}:{}),...opening,...(desk?{desk}:{})},extra);
  }
  if(request.method==='POST'){
   if(request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin'||!signed&&!a||!same(request.headers.get('x-csrf-token'),signed?.csrf||a?.csrf))deny('CSRF_FAILED',403);
  }
  if(path.startsWith('/workspace/api/auth/')){
   if(!a)deny('SIGN_IN_EXPIRED',401);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);let result;
   if(path==='/workspace/api/auth/google/start'){
    if(!googleAuth)deny('GOOGLE_UNAVAILABLE',503);
    const {returnFragment,automatic=false}=await body(request,['returnFragment','automatic']);
    if(typeof automatic!=='boolean')deny('INVALID_REQUEST',400);
    const resume=automatic?cookie(request,returnName):null;
    if(automatic&&(signed||!resume||!googleAuth.canResume?.(resume)))deny('GOOGLE_SIGN_IN_EXPIRED',401);
    const browser=random(),v=await googleAuth.start({browser,returnFragment:coachReturnFragment(returnFragment),resume});
    return json(200,{url:v.url},{'Set-Cookie':'__Host-ss_google_flow='+browser+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600'});
   }
   if(path.endsWith('/register-options')){const v=await body(request,['token','method']);return json(200,await auth.registrationOptions({...v,browser:a.browser}));}
   if(coaches.recovery && path==='/workspace/api/auth/recover-options'){
    if(signed)deny();
    const {code}=await body(request,['code']);
    return json(200,await coaches.recovery.options({code,browser:a.browser}));
   }
   if(path.endsWith('/register-finish')){const v=await body(request,['challengeId','response']);result=await auth.verifyRegistration({...v,browser:a.browser});}
   else if(coaches.recovery && path==='/workspace/api/auth/recover-finish'){
    if(signed)deny();
    const input=await body(request,['challengeId','response']);
    result=await coaches.recovery.finish({...input,browser:a.browser});
   }
   else if(path.endsWith('/login-options')){const v=await body(request,['email']);return json(200,await auth.loginOptions({address:v.email,browser:a.browser}));}
   else if(path.endsWith('/login-finish')){const v=await body(request,['challengeId','response']);result=await auth.verifyLogin({...v,browser:a.browser});}
   else deny('NOT_FOUND',404);
   return forgetGoogle(json(200,{profile:result.profile,csrfToken:result.csrf,...balanceOpening(request,result.profile)},{'Set-Cookie':'__Host-ss_staff='+result.token+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200'}));
  }
  if(!signed)deny('SIGN_IN_REQUIRED',401);const actor=signed.actor;
  if(coaches.programmes)recheck=()=>currentSession(raw,signed);
  if(coaches.recovery && path.startsWith('/workspace/api/recovery/')){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.owner(actor);
   const route=path.slice('/workspace/api/recovery/'.length);
   const start=route==='authorize';
   const input=await body(request,start?['action','email']:['challengeId','response','email']);
   const action=start?input.action:route;
   if(!['issue','replace','backup'].includes(action))deny('NOT_FOUND',404);
   if(action==='replace' ? typeof input.email!=='string'||input.email.length>254 : input.email!==undefined)
    deny('INVALID_REQUEST',400);
   if(action==='backup'&&!coaches.downloadBackup)deny('BACKUP_DISABLED',409);
   // Bind this single passkey assertion to the existing owner session, target
   // and action. It cannot be exchanged for an ordinary sign-in or vice versa.
   const purpose='step-up:'+createHash('sha256').update(JSON.stringify([action,actor.email,input.email||'',raw])).digest('hex');
   if(start)return json(200,await auth.loginOptions({address:actor.email,browser:raw},purpose));
   const {actor:verified}=await auth.verifyLogin({challengeId:input.challengeId,response:input.response,browser:raw},purpose);
   const current=currentSession(raw,signed).actor;
   if(verified.email!==current.email || verified.sessionVersion!==current.sessionVersion)deny();
   coaches.owner(current);
   if(action==='issue')return json(200,coaches.recovery.issue(current));
   if(action==='replace')return json(200,coaches.recovery.replace(current,{email:input.email}));
   const result=await coaches.downloadBackup(current);
   coaches.owner(currentSession(raw,signed).actor);
   return json(200,result);
  }
  if(coaches.programmes && actor.role==='admin'){
   // This applies only to the standalone academy. A regular administrator
   // can browse the desk but cannot write through any of its staff routes.
   const route=path.slice('/workspace/api/'.length);
   if(!actor.familyAccess && !['desk','refresh','session','logout','coaching-team','coaching-team/notes',
     'drills/list','resources/list','diagrams/list','programmes','programmes/registrations','roster-options'].includes(route))deny();
   if(['users','users/save','users/invite','assign','audit','sessions/create'].includes(route))deny('OWNER_ONLY');
  }
  if(path==='/workspace/api/v1/ledger/attendance'){
   coaches.owner(actor);if(!ledgerCorrection)deny('NOT_FOUND',404);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   const input=await body(request,['key','id','expected','mark']);
   return json(200,ledgerCorrection(currentSession(raw,signed).actor,input));
  }
  if(path==='/workspace/api/v1/ledger/camp-change'){
   coaches.owner(actor);if(!campChange)deny('NOT_FOUND',404);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   const input=await body(request,['action','reason','id','preview','bookingId','playerId','sessions','feeCents','messageId','amountCents','reference','depositDate','sentId','allocationId','paymentId','secondId','lines']);
   const current=currentSession(raw,signed).actor;
   coaches.owner(current);
   const result=await campChange(current,input);
   coaches.owner(currentSession(raw,signed).actor);
   return json(200,result);
  }
  if(path==='/workspace/api/v1/ledger/query'){
   coaches.owner(actor);if(!nativeLedger)deny('NOT_FOUND',404);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   const input=await body(request,['view','kind','id','search','status','after']);
   const result=await nativeLedger(currentSession(raw,signed).actor,input); coaches.owner(currentSession(raw,signed).actor); return json(200,result);
  }
  const inquiry=/^\/workspace\/api\/coach-inquiry\/([a-f0-9]{10,32})$/.exec(path);
  if(inquiry&&['GET','POST'].includes(request.method)){
   const mailbox=coachMailbox(actor);
   if(!mailbox||!attention)deny();
   const payload={action:'coach-message',mailbox,id:inquiry[1]};
   if(request.method==='POST'){
    const {text}=await body(request,['text']);
    if(typeof text!=='string'||!text.trim()||text.length>12000)deny('INVALID_REQUEST',400);
    try{return json(200,await attention({...payload,text}));}
    catch(error){
     const pending=['REPLY_PENDING','connection-failed'].includes(error.message);
     return json(409,{message:pending?'Delivery is unconfirmed. Retry the same text to check before sending another reply.':'Gmail could not send this reply. Check the inquiry and sender connection.'});
    }
   }
   let message;
   try{message=await attention(payload);}catch{deny('NOT_FOUND',404);}
   currentSession(raw,signed);
   const nonce=random();
   return new Response(inquiryHtml(message,signed.csrf,basePath,nonce),{headers:{...headers,'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"}});
  }
  if(path==='/workspace/api/session-roster/options'||path==='/workspace/api/session-roster/add'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.owner(actor);if(!sessionRoster)deny('ROSTER_UNAVAILABLE',503);
   const add=path.endsWith('/add');
   const input=await body(request,add?['id','sessionId','playerId','newName','familyId','mode','rateCents']:['sessionId']);
   coaches.requireSession(currentSession(raw,signed).actor,input.sessionId);
   let result;
   try{result=await sessionRoster(add?'coach-roster-add':'coach-roster-options',{actor:actor.email,input});}
   finally{if(add){sessionBooks?.invalidate?.({keepLastChecked:true});familyLedger?.invalidateDirectory?.();}}
   const current=currentSession(raw,signed).actor;coaches.owner(current);coaches.requireSession(current,input.sessionId);
   if(add&&!result.duplicate)coaches.recordAudit(current,'session-player-added',input.sessionId,{playerId:result.playerId,mode:input.mode,added:result.added});
   return json(200,result);
  }
  if(path==='/workspace/api/receipt-allocation-options'&&request.method==='POST'){
   coaches.owner(actor);if(!bookingPayments)deny('PAYMENT_DISABLED',403);
   const input=await body(request,['familyId','playerId','receiptId','fromBookingId']);
   const current=currentSession(raw,signed).actor;coaches.owner(current);
   try{return json(200,await bookingPayments('receipt-allocation-options',{actor:current.email,input}));}
   finally{coaches.owner(currentSession(raw,signed).actor);}
  }
  if(path==='/workspace/api/booking-payment'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.owner(actor);if(!bookingPayments)deny('PAYMENT_DISABLED',403);
   const {payerName,...submitted}=await body(request,['id','familyId','playerId','date','method','reference','items','payerName','receiptId','unappliedCents','fromBookingId','fromCents','returnCents','receivedCents']);
   const current=currentSession(raw,signed).actor;coaches.owner(current);
   const resume=Object.keys(submitted).length===1&&typeof submitted.id==='string';
   const input=resume?submitted:{id:submitted.id,...validateBookingPayment(submitted,new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone}).format(new Date(clock())))};
   const name=typeof payerName==='string'&&payerName.trim()?payerName.trim().slice(0,160):input.familyId?'Family':'Player';
   const estimate=request.headers.get('X-Coach-Expected-Owing-Cents');
   const original=coaches.rememberPayment(current,input,name,/^\d{1,16}$/.test(estimate)?Number(estimate):null);
   let payer=original;
   let saved;
   try{
    await writeAccepted?.();
    coaches.owner(currentSession(raw,signed).actor);
    saved=await bookingPayments('record-booking-payment',{actor:current.email,input:original});
    if(saved.alreadySaved&&!saved.allocationSaved){
     payer=saved.payer||original;
     const last=sessionBooks?.lastUnpaid?.();
     const balanceSnapshot=Array.isArray(last?.rows)&&Number.isFinite(last.checkedAt)&&Number.isFinite(saved.confirmedAt)&&last.checkedAt>=saved.confirmedAt?last:null;
     let confirmation=saved.paymentConfirmation;
     if(confirmation&&(!balanceSnapshot||balanceSnapshot.checkedAt!==saved.confirmedAt||confirmation.remainingDueCents===undefined)){
      const remainingDueCents=balanceSnapshot?payerDueCents(balanceSnapshot.rows,payer):undefined;
      const {payerName,amountCents,receiptId,familyId,playerId,date,method,recordedAt}=confirmation;
      confirmation={payerName,amountCents,receiptId,familyId,playerId,date,method,recordedAt,remainingDueCents};
     }
     saved={saved:true,paymentConfirmation:confirmation,balanceSnapshot};
    }
   }catch(error){
    if(error.status>=400&&error.status<500&&['INVALID_PAYMENT','PAYMENT_CONFLICT','PAYMENT_ALREADY_EXISTS','PAYMENT_LEDGER_CHANGED','PAYMENT_PENDING'].includes(error.code))coaches.forgetPayment(current,input.id);
    throw error;
   }finally{sessionBooks?.invalidate?.({balanceSnapshot:saved?.balanceSnapshot});}
   if(saved?.saved===true){
    if(saved.allocationSaved||Array.isArray(saved.balanceSnapshot?.rows))coaches.forgetPayment(current,input.id);
    else coaches.awaitPaymentBalance(current,input.id);
    if(saved.allocationSaved)familyLedger?.invalidateDirectory?.();
   }
   coaches.owner(currentSession(raw,signed).actor);
   const snapshot=saved?.balanceSnapshot;
   if(request.headers.get('X-Coach-Payment-Balance')==='payer'&&saved?.saved===true&&Array.isArray(snapshot?.rows)&&Number.isFinite(snapshot.checkedAt)&&(payer.familyId||payer.playerId)){
    const key=payer.familyId?{familyId:payer.familyId}:{playerId:payer.playerId};
    const rows=snapshot.rows.filter(row=>samePayer(row,key));
    return json(200,{saved:true,paymentConfirmation:saved.paymentConfirmation,payerBalance:{...key,rows,checkedAt:snapshot.checkedAt}});
   }
   return json(200,saved);
  }
  if(path==='/workspace/api/pass-visits/preview'||path==='/workspace/api/pass-visits/apply'){
   coaches.owner(actor);
   if(!passVisits||!sessionBooks)deny('NOT_FOUND',404);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   const apply=path.endsWith('/apply'),isRecordId=value=>typeof value==='string'&&/^rec[A-Za-z0-9]{14}$/.test(value);
   const input=await body(request,apply?['attendanceId','passId','sourceAttendanceId','commandId','revision']:['attendanceId']);
   if(!isRecordId(input.attendanceId)||apply&&(!isRecordId(input.passId)||
      input.sourceAttendanceId!==null&&!isRecordId(input.sourceAttendanceId)||
      typeof input.commandId!=='string'||!/^[A-Za-z0-9_-]{16,100}$/.test(input.commandId)||
      typeof input.revision!=='string'||!/^[a-f0-9]{64}$/.test(input.revision)))deny('INVALID_REQUEST',400);
   const current=currentSession(raw,signed).actor;
   coaches.owner(current);
   const result=await passVisits(apply?'apply':'preview',input,current);
   if(apply){
    sessionBooks.invalidate?.();
    familyLedger?.invalidateDirectory?.();
   }
   coaches.owner(currentSession(raw,signed).actor);
   return json(200,result);
  }
  if(path==='/workspace/api/books-outcome'&&request.method==='POST'){
   coaches.owner(actor);if(!bookOutcome)deny('ACCESS_DENIED',403);
   const {bookingId,attendanceId,decision}=await body(request,['bookingId','attendanceId','decision']);
   const report=await sessionBooks({});
   const row=report.rows.find(r=>r.bookingId===bookingId && (decision==='Cancelled'?r.canCancel===true:
    decision==='Did not attend'&&r.absenceOptions?.some(a=>a.id===attendanceId)));
   if(!row)deny('BOOK_REVIEW_CHANGED',409);
   coaches.owner(currentSession(raw,signed).actor);
   await bookOutcome(decision,bookingId,attendanceId);
   coaches.recordAudit(actor,'books-outcome',bookingId,{attendanceId,decision});
   return json(200,{saved:true});
  }
  if(path==='/workspace/api/books-review'&&request.method==='POST'){
   coaches.owner(actor);
   const {key,decision}=await body(request,['key','decision']);
   if(typeof key!=='string'||!/^([a-f0-9]{64})$/.test(key))deny('INVALID_REQUEST',400);
   // Review decisions apply only to this fingerprint, so a recent report is sufficient.
   const report=await sessionBooks({unpaid:true});
   if(!report.rows.some(row=>bookReviewKey(row)===key))deny('BOOK_REVIEW_CHANGED',409);
   return json(200,coaches.decideBookReview(currentSession(raw,signed).actor,key,decision));
  }
  if(path==='/workspace/api/review-visit-balance'&&request.method==='POST'){
   coaches.requireFamilyAccess(actor);
   if(!sessionBooks)deny('SESSION_BOOKS_UNAVAILABLE',503);
   const {sessionId,attendanceId,playerId}=await body(request,['sessionId','attendanceId','playerId']);
   if(![sessionId,attendanceId,playerId].every(id=>typeof id==='string'&&/^rec[A-Za-z0-9]{14}$/.test(id)))deny('INVALID_REQUEST',400);
   const checking=actor.role==='owner'?coaches.paymentsAwaitingBalance(actor):[];
   let report,pending;
   try{
    [report,pending]=await Promise.all([sessionBooks({unpaid:true,refresh:true}),
     actor.role==='owner'&&bookingPayments?bookingPayments('pending-booking-payments'):[]]);
   }finally{coaches.requireFamilyAccess(currentSession(raw,signed).actor);}
   const visits=report.rows.filter(r=>r.playerId===playerId&&(r.scope==='session'?
    r.attendanceId===attendanceId&&r.sessionId===sessionId&&r.attendanceStatus==='Present':
    r.attendanceOptions?.some(v=>v.id===attendanceId&&v.sessionId===sessionId&&v.status==='Present')));
   const balances=checkedPaymentBalances(actor,checking,report);
   const visitResult=result=>json(200,{...result,...balances});
   if(visits.length!==1)return visitResult({state:'review'});
   const row=visits[0],payer=row.familyId||playerId;
   if(pendingForOverview(actor,pending).some(p=>(p.familyId||p.playerId)===payer))return visitResult({state:'pending'});
   if(row.status==='package')return visitResult({state:row.scope==='session'||row.sessionLabel==='Pass or package'?'package':'review'});
   if(row.status==='paid'||row.status==='no-charge')return visitResult({state:row.status});
   if(!isUnpaidSession(row)||!row.bookingId)return visitResult({state:'review'});
   return visitResult({state:row.scope==='booking'?'shared':'due',dueCents:Math.round(row.amountDue*100),bookingId:row.bookingId,
    ...(row.familyId?{familyId:row.familyId}:{playerId}),payerName:row.familyName||row.playerName,
    payerDueCents:actor.role==='owner'?payerDueCents(report.rows,row):undefined});
  }
  if(path==='/workspace/api/books-csv'){
   coaches.owner(actor);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   if(!booksExport)deny('NOT_FOUND',404);
   const input=await body(request,['startDate','endDate']);
   const {csv}=await booksExport(currentSession(raw,signed).actor,input);
   coaches.owner(currentSession(raw,signed).actor);
   return new Response(csv,{headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="coach-desk-books-'+input.startDate+'-to-'+input.endDate+'.csv"'}});
  }
  if(path==='/workspace/api/session-books'){
   coaches.requireFamilyAccess(actor);
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   const input=await body(request,['view']);
   const statement=input.view==='statement',unpaid=input.view==='unpaid',payments=input.view==='payments';
   if('view' in input && !statement && !unpaid && !payments)deny('INVALID_REQUEST',400);
   const target=request.headers.get('X-Coach-Balance');
   const selection=/^(booking|family|player)-(rec[A-Za-z0-9]{14})$/.exec(target);
   if(statement&&!selection||target!==null&&(!selection||unpaid||payments))deny('INVALID_REQUEST',400);
   const checkAccess=()=>coaches.requireFamilyAccess(currentSession(raw,signed).actor);
   checkAccess();
   if(!sessionBooks)deny('SESSION_BOOKS_UNAVAILABLE',503);
   const freshUnpaid=unpaid&&request.headers.get('X-Coach-Refresh')==='unpaid';
   const hint=statement&&request.headers.get('X-Coach-Balance-Checked');
   const fromCheckedAt=typeof hint==='string'&&/^\d{1,15}$/.test(hint)?Number(hint):null;
   const readOptions=selection||freshUnpaid?{unpaid:true,refresh:true}:{unpaid:unpaid||payments};
   if(fromCheckedAt!==null)readOptions.fromCheckedAt=fromCheckedAt;
   if(freshUnpaid&&request.headers.get('X-Coach-Roster')==='last-checked')readOptions.openingRoster=true;
   const checking=freshUnpaid&&bookingPayments&&actor.role==='owner'?coaches.paymentsAwaitingBalance(actor):[];
   let report,pendingPayments,revision;
   // A payment can finish while an earlier phone refresh is still reading Airtable.
   // Both origins share the reader and invalidate it when the write finishes.
   do{
    revision=sessionBooks.revision?.();
    try{
     [report,pendingPayments]=await Promise.all([
      sessionBooks(readOptions),
      unpaid&&bookingPayments&&actor.role==='owner'?bookingPayments('pending-booking-payments'):[]
     ]);
    }finally{
     checkAccess();
    }
   }while(revision!==sessionBooks.revision?.());
   if(!Array.isArray(report?.rows))deny('SESSION_BOOKS_UNAVAILABLE',503);
   if(payments)return json(200,{receipts:paymentHistoryRows(report),checkedAt:report.checkedAt??clock()});
   const matches=row=>!selection||(selection[1]==='booking'?row.bookingId===selection[2]:
    selection[1]==='family'?row.familyId===selection[2]:!row.familyId&&row.playerId===selection[2]);
   const passAction=row=>passVisits&&actor.role==='owner'&&row.weeklySession&&row.scope==='session'&&row.attendanceId&&
    row.attendanceStatus==='Present'&&['due','review'].includes(row.status)&&(!row.bookingType||row.bookingType==='Drop-in')
    ?{...row,canPreviewPassVisit:true}:row;
   if(selection&&!statement){
    const rows=report.rows.filter(row=>isUnpaidSession(row)&&matches(row));
    return json(200,{rows:rows.map(passAction),checkedAt:report.checkedAt??clock()});
   }
   if(unpaid){
    const rows=unpaidSessionRows(report);
    checkAccess();const balances=checkedPaymentBalances(actor,checking,report);
    const pending=pendingForOverview(actor,pendingPayments);
    return json(200,{rows:rows.map(passAction),recentPayments:recentPaymentRows(report.receipts),checkedAt:report.checkedAt??clock(),...balances,...(pending.length?{pendingPayments:pending}:{})});
   }
   const decisions=coaches.bookDecisions();
   const rows=report.rows.filter(matches).flatMap(row=>{
    const reviewKey=bookReviewKey(row);
    if(!reviewKey)return [row];
    const decision=decisions.get(reviewKey);
    if(decision==='Deleted')return [];
    return [{...row,reviewKey,...(decision?{status:'resolved',decision}:{})}];
   });
   const payer=statement&&selection[1]==='booking'&&actor.role==='owner'?rows[0]:null;
   const owing=payer&&rows.every(row=>samePayer(row,payer))?payerDueCents(report.rows,payer):undefined;
   return json(200,{rows:rows.map(passAction),payerDueCents:owing,...(statement?{checkedAt:report.checkedAt??clock()}:{}),...(report.asOf?{asOf:report.asOf}:{}),...(report.receipts?{receipts:report.receipts.filter(matches)}:{})});
  }
  if(path==='/workspace/api/automation-history'&&request.method==='POST'){
   coaches.owner(actor);if(!automationHistory)deny('NOT_FOUND',404);
   const {query,kind,id}=await body(request,['query','kind','id']);
   const record=kind!==undefined||id!==undefined;
   if(record){
    if(ledgerReady()!=='native'||query!==undefined||!['bookings','payments'].includes(kind)||typeof id!=='string'||
      !/^(?:rec[A-Za-z0-9]{14}|[a-f0-9]{32})$/.test(id))deny('INVALID_SEARCH',400);
   }else if(typeof query!=='string'||query.trim().length<3||query.length>200)deny('INVALID_SEARCH',400);
   const current=currentSession(raw,signed).actor;
   coaches.owner(current);
   const result=await automationHistory(query,current,record?{kind,id}:undefined);
   coaches.owner(currentSession(raw,signed).actor);
   return json(200,result);
  }
  if(path==='/workspace/api/owner-review-decision'&&request.method==='POST'){
   coaches.owner(actor);if(!saveOwnerDecision)deny('NOT_FOUND',404);
   const input=await body(request,['kind','id','value','receiptId','revision']);
   coaches.owner(currentSession(raw,signed).actor);
   return json(200,await saveOwnerDecision({input,actor:actor.email}));
  }
  if(path==='/workspace/api/owner-workflows'&&request.method==='GET'){
   coaches.owner(actor);if(!readOwnerWorkflows)deny('NOT_FOUND',404);
   const reader=preview||createOperationsPreview({cookieKey,origin,coaches,overview,familyLedger,clock});
   const desk=await reader.read(actor).catch(()=>null);
   const report=await readOwnerWorkflows({desk:desk?{sessions:desk.sessions}:null});
   coaches.owner(currentSession(raw,signed).actor);
   return json(200,report);
  }
  if(path.startsWith('/workspace/api/gmail-sync/')){
   coaches.owner(actor);
   const action=path.slice('/workspace/api/gmail-sync/'.length);
   if(action==='retry-camp-placement'&&request.method==='POST'){
    if(!retryCampPlacement||ledgerReady()!=='native'||!automationHistory)deny('NOT_FOUND',404);
    const {messageId,reference}=await body(request,['messageId','reference']);
    if(!campRetryTarget(messageId,reference))deny('INVALID_REQUEST',400);
    const current=currentSession(raw,signed).actor;
    coaches.owner(current);
    const history=await automationHistory(messageId,current);
    coaches.owner(currentSession(raw,signed).actor);
    if(!history.results.some(({retryCampPlacement:r})=>r?.messageId===messageId&&r.reference===reference))deny('REVIEW_CHANGED',409);
    const {status}=await retryCampPlacement({messageId,reference});
    coaches.owner(currentSession(raw,signed).actor);
    return json(200,{status:['placed','already-placed'].includes(status)?status:'review'});
   }
   if(!gmailSync)deny('NOT_FOUND',404);
   if(action==='status'&&request.method==='GET')return json(200,await gmailSync('status'));
   if(request.method!=='POST'||!['connect','disconnect','connect-labels','stop-labels','connect-calendar','connect-calendar-write'].includes(action))deny('NOT_FOUND',404);
   await body(request,[]);
   if(action==='disconnect'||action==='stop-labels')return json(200,await gmailSync(action));
   const consent=await gmailSync('start',{ownerAddress:actor.displayEmail||actor.email,labelFiling:action==='connect-labels',...(action==='connect-calendar'?{calendar:true}:{}),...(action==='connect-calendar-write'?{calendarWrite:true}:{})});
   return json(200,{url:consent.url},{'Set-Cookie':'__Host-ss_mail_consent='+consent.browser+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600'});
  }
  if(path==='/workspace/api/family-followups'&&['GET','POST'].includes(request.method)){
   coaches.owner(actor);
   if(!familyFollowups)deny('NOT_FOUND',404);
   if(request.method==='POST')await body(request,[]);
   return json(200,await familyFollowups(request.method==='POST'));
  }
  if(path==='/workspace/api/roster-review/snooze'&&request.method==='POST'){
   coaches.owner(actor);
   const {keys,snoozed}=await body(request,['keys','snoozed']);
   if(!Array.isArray(keys)||keys.length>256)deny('INVALID_REQUEST',400);
   const snapshot=await overview({});
   const available=new Set(snapshot.sessions.flatMap(session=>(session.issues||[]).map(issue=>rosterReviewKey(session,issue))));
   const existing=new Set(coaches.reviewSnoozes(actor));
   if(keys.some(key=>!available.has(key)&&!(snoozed===false&&existing.has(key))))deny('REVIEW_CHANGED',409);
   return json(200,coaches.snoozeReviews(actor,keys,snoozed));
  }
  if(path.startsWith('/workspace/api/needs-attention/')&&request.method==='POST'){
   const mailbox=coachMailbox(actor);
   if(!mailbox)coaches.requireFamilyAccess(actor);
   if(!attention)deny('ATTENTION_UNAVAILABLE',503);
   const kind=path.split('/').pop();
   if(mailbox&&kind!=='inquiries')deny();
   if(kind==='other')coaches.owner(actor);
   if(!['registrations','inquiries','payments','other'].includes(kind))deny('NOT_FOUND',404);
   const input=await body(request,['cursor','completionToken','completed','receipt','history']);
   if(mailbox&&('completionToken' in input||'completed' in input||'receipt' in input))deny();
   if('completionToken' in input||'completed' in input||'receipt' in input){
    if('cursor' in input||'history' in input||('receipt' in input&&(typeof input.receipt!=='string'||input.receipt.length>54000))||typeof input.completed!=='boolean'||typeof input.completionToken!=='string'||!/^([\w-]{43})\.([\w-]{43})$/.test(input.completionToken))deny('INVALID_REQUEST',400);
    return json(200,await attention({kind,completionToken:input.completionToken,completed:input.completed,receipt:input.receipt,...(kind==='registrations'&&actor.role==='owner'?{allowOwnerApprovals:true}:{})}));
   }
   const {cursor=''}=input;
   if(typeof cursor!=='string'||cursor.length>512||!/^[a-zA-Z0-9_=-]*$/.test(cursor))deny('INVALID_REQUEST',400);
   if('history' in input&&(input.history!==true||cursor&&!/^[\w-]{43}$/.test(cursor)))deny('INVALID_REQUEST',400);
   const scope={kind,...(mailbox?{mailbox}:{}),...(kind==='registrations'&&actor.role==='owner'?{allowOwnerApprovals:true}:{}),
    ...(kind==='inquiries'&&!mailbox&&(actor.role==='owner'||actor.familyAccess===true)?{allowStudioInquiryNotes:true}:{})};
   const page=await attention({...scope,cursor,history:input.history});
   if(input.history||request.headers.get('X-Coach-Report-History')!=='first-page'||page.next)return json(200,page);
   // The live pages can record completions. Start history only after the last live page.
   currentSession(raw,signed);
   let firstHistory=null;
   try{firstHistory=await attention({...scope,cursor:'',history:true});}
   catch(error){if(error.status===401||error.status===403)throw error;}
   currentSession(raw,signed);
   return json(200,{...page,firstHistory});
  }
  if(path.startsWith('/workspace/api/match-analysis/')){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   const sessionActor=()=>currentSession(raw,signed).actor;
   const action=path.slice('/workspace/api/match-analysis/'.length);
   const checkingDraft=action==='report-email-draft-status';
   if(checkingDraft||action==='report-email-draft'){
    coaches.requireFamilyAccess(sessionActor());
    const {playerId,reportId,version}=await body(request,['playerId','reportId','version']);
    if(typeof playerId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(playerId)||typeof reportId!=='string'||
       !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(reportId)||!Number.isSafeInteger(version)||version<1)deny('INVALID_PARENT_REPORT',400);
    const accessDraft=checkingDraft?findParentReportEmail:parentReportEmail;
    if(!accessDraft||!familyLedger?.reportRecipient)deny('REPORT_MAIL_UNAVAILABLE',503);
    function savedReport(recipient){
     const fresh=sessionActor();coaches.requireFamilyAccess(fresh);
     const report=coaches.playerMatchLog(fresh,playerId,null).reports.find(item=>item.id===reportId);
     if(!report)deny('PARENT_REPORT_UNAVAILABLE',404);
     if(report.version!==version||report.staleAssessment)deny('PARENT_REPORT_CHANGED',409);
     if(report.assessmentId && (!report.canDraftEmail || recipient && !coaches.canDraftAssessmentTo(fresh,report,recipient)))
      deny('REPORT_SHARING_UNCONFIRMED',403);
     return report;
    }
    savedReport();
    const contact=await familyLedger.reportRecipient(playerId);
    if(!contact)deny('REPORT_PARENT_UNVERIFIED',409);
    const {observationSummary,strengths,trainingFocus,progress,checkId,assessmentId}=savedReport(contact.recipient);
    try{
     const result=await accessDraft({playerId,reportId,version,...contact,
      report:{observationSummary,strengths,trainingFocus,progress,checkId:!!(checkId||assessmentId)}});
     savedReport(contact.recipient);
     if(checkingDraft&&!result)return json(200,{draft:null});
     if(checkingDraft){
      const latest=await familyLedger.reportRecipient(playerId);
      savedReport(contact.recipient);
      if(!latest||latest.familyId!==contact.familyId||latest.playerName!==contact.playerName||latest.recipient!==contact.recipient)
       deny('REPORT_DRAFT_REVIEW',409);
     }
     const draft={recipient:contact.recipient,draftId:result.draftId,draftUrl:result.draftUrl};
     return json(200,checkingDraft?{draft}:draft);
    }catch(error){
     if(error.message==='REPORT_DRAFT_REVIEW')deny('REPORT_DRAFT_REVIEW',409);
     if(error.message==='REPORT_FONT_UNAVAILABLE')deny('REPORT_FONT_UNAVAILABLE',503);
     if(error.message==='REPORT_FONT_UNSUPPORTED')deny('REPORT_FONT_UNSUPPORTED',422);
     if(error.code)throw error;
     deny('REPORT_MAIL_UNAVAILABLE',503);
    }
   }
   if(action==='player'||Object.hasOwn(matchLogFields,action)){
    const input=await body(request,action==='player'?['playerId']:matchLogFields[action]);
    const roster=sessionActor().familyAccess?null:await overview({});
    if(action==='player'){
     const current=sessionActor(),log=coaches.playerMatchLog(current,input.playerId,roster);
     const moments=coaches.playerAssessmentMoments(current,input.playerId);
     return json(200,moments.length?{...log,assessmentMoments:moments}:log);
    }
    if(action==='report')return json(200,{report:coaches.saveParentReport(sessionActor(),input,roster)});
    // Linked evidence already proves a player exists. A new direct observation
    // needs the same active player check used when linking an inquiry.
    if(action==='observation'&&!input.messageId&&sessionActor().familyAccess){
      const players=await familyLedger.registeredPlayers();
      if(!coaches.activeRegisteredPlayers(sessionActor(),players).some(player=>player.id===input.playerId))deny('PLAYER_NOT_FOUND',404);
    }
    return json(200,{[action]:coaches.addMatchLogEntry(sessionActor(),action,input,roster)});
   }
   const current=()=>coaches.matchAnalysisAccess(sessionActor());
   const permitted=current();
   const fields={
    source:['messageId'],link:['messageId','playerId','version','focus','details','nextAction'],
    move:['messageId','fromPlayerId','playerId','version']
   };
   if(!Object.hasOwn(fields,action))deny('NOT_FOUND',404);
   if(action==='move')coaches.owner(permitted);
   if(!attention)deny('ATTENTION_UNAVAILABLE',503);
   const input=await body(request,fields[action]);
   if(typeof input.messageId!=='string'||!/^[a-f0-9]{10,32}$/i.test(input.messageId))deny('INVALID_MATCH_INTAKE',400);
   const mailbox=coachMailbox(actor);
   const source=await attention({action:'match-analysis-source',id:input.messageId,...(mailbox?{mailbox}:{})});
   current();
   if(!source||!['video','observation'].includes(source.kind)||!Array.isArray(source.mailboxes))deny('MATCH_INQUIRY_UNAVAILABLE',404);
   const roster=permitted.familyAccess?null:await overview({});
   if(action==='source'){
    const {messageId,kind,subject}=source;
    const href=mailbox?(source.open?basePath+'/api/coach-inquiry/'+messageId:null):source.href;
    const fresh=current();
    return json(200,{source:{messageId,kind,subject,...(href?{href}:{})},intake:coaches.matchAnalysisBySource(fresh,source,roster),
      ...(roster?{players:coaches.matchAnalysisPlayers(fresh,roster)}:{})});
   }
   if(typeof input.playerId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(input.playerId))deny('INVALID_PLAYER',400);
   if(permitted.familyAccess){
    const players=await familyLedger.registeredPlayers();
    if(!coaches.activeRegisteredPlayers(current(),players).some(player=>player.id===input.playerId))deny('PLAYER_NOT_FOUND',404);
   }
   return json(200,{intake:action==='move'?coaches.moveMatchAnalysis(current(),source,input):coaches.linkMatchAnalysis(current(),source,input,roster)});
  }
  if(path==='/workspace/api/player-paid-bookings'&&request.method==='POST'){
   coaches.requireFamilyAccess(actor);
   const {playerId}=await body(request,['playerId']);
   if(typeof playerId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(playerId))deny('INVALID_PLAYER',400);
   const bookings=await familyLedger.paidPlayerBookings(playerId);
   const fresh=currentSession(raw,signed).actor;
   coaches.requireFamilyAccess(fresh);
   if(coaches.playerProfileRemoved(fresh,playerId))deny('PROFILE_REMOVED',404);
   return json(200,{bookings});
  }
  if(path==='/workspace/api/registered-players'&&request.method==='GET'){
   coaches.requireFamilyAccess(actor);
   const players=await familyLedger.registeredPlayers();
   return json(200,{players:coaches.activeRegisteredPlayers(currentSession(raw,signed).actor,players)});
  }
  if(path==='/workspace/api/deleted-player-profiles'){
   if(request.method!=='GET')deny('METHOD_NOT_ALLOWED',405);
   return json(200,{players:await deletedProfiles(raw,signed)});
  }
  if(path==='/workspace/api/restore-player-profile'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   const {playerId,removalKey}=await body(request,['playerId','removalKey']);
   return json(200,coaches.restorePlayerProfile(currentSession(raw,signed).actor,playerId,removalKey));
  }
  if(path==='/workspace/api/delete-player-profile'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   const {playerId}=await body(request,['playerId']);
   if(coaches.playerProfileRemoved(currentSession(raw,signed).actor,playerId))return json(200,{playerId});
   const {sessions}=await overview({});
   let profile=rosterProfileLabels(sessions,new Set([playerId])).get(playerId);
   if(!profile){
    coaches.requireFamilyAccess(currentSession(raw,signed).actor);
    const players=await familyLedger.registeredPlayers();
    const player=players.find(player=>player.id===playerId);
    if(player)profile={name:player.name,familyId:player.familyId};
   }
   const fresh=currentSession(raw,signed).actor;
   if(!profile)deny('ROSTER_PLAYER_UNAVAILABLE',404);
   return json(200,coaches.removePlayerProfile(fresh,playerId,profile));
  }
  if(path==='/workspace/api/families'&&request.method==='GET'){
   coaches.requireFamilyAccess(actor);
   const includePlayerLinks=request.headers.get('X-Coach-Family-View')!=='names';
   const families=await familyLedger.directory({reuseRecent:true,includePlayerLinks});
   const fresh=currentSession(raw,signed).actor;
   const active=new Set(coaches.activeRegisteredPlayers(fresh,families.filter(row=>row.unlinkedPlayer)).map(player=>player.id));
   return json(200,{families:families.filter(row=>!row.unlinkedPlayer||active.has(row.id)),...(familyParentName?{canAddParentName:true}:{})});
  }
  if(path==='/workspace/api/families/link-options'){
   if(request.method!=='GET')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   const families=await familyLedger.linkOptions();
   coaches.requireFamilyAccess(currentSession(raw,signed).actor);
   return json(200,{families});
  }
  if(path==='/workspace/api/families/link-player'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   if(!familyPlayerLink)deny('FAMILY_LINK_UNAVAILABLE',503);
   const input=validatePlayerFamilyLink(await body(request,['playerId','familyId','expectedFamilyId','transferFinances']));
   const current=currentSession(raw,signed).actor;
   if(coaches.playerProfileRemoved(current,input.playerId))deny('PROFILE_REMOVED',404);
   let result;
   try{result=await familyPlayerLink(current.email,input);}
   catch(error){
    if(!(error instanceof Error)||!['FAMILY_TRANSFER_REVIEW','FAMILY_TRANSFER_PENDING','FAMILY_TRANSFER_IN_PROGRESS'].includes(error.code))throw error;
    const message=error.code==='FAMILY_TRANSFER_REVIEW'?'Review the listed records before completing this move.':
     error.code==='FAMILY_TRANSFER_IN_PROGRESS'?'Another family move for this player needs to finish first.':
     'Coach Desk could not confirm the full move. Retry the same move to finish it.';
    return json(error.status,{error:error.code,message,...(error.issues && {issues:error.issues}),...(error.pendingMove && {pendingMove:error.pendingMove})});
   }
   finally{coaches.requireFamilyAccess(currentSession(raw,signed).actor);}
   if(result?.playerId!==input.playerId||result.familyId!==input.familyId)deny('FAMILY_LINK_UNAVAILABLE',503);
   if(result.changed){
    const {playerId,familyId,expectedFamilyId}=input;
    if(expectedFamilyId)coaches.recordAudit(current,familyId?'player-moved-to-family':'player-unlinked-from-family',playerId,{previousFamilyId:expectedFamilyId,familyId,...((result.transferred?.bookings||result.transferred?.payments)&&{transferred:result.transferred})});
    else coaches.recordAudit(current,'player-linked-to-family',playerId,{familyId});
   }
   return json(200,{playerId:input.playerId,familyId:input.familyId,...(input.transferFinances && {transferred:result.transferred})});
  }
  if(path==='/workspace/api/directory/create'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   if(!directoryCreate)deny('DIRECTORY_CREATE_UNAVAILABLE',503);
   const input=validateDirectoryCreate(await body(request,['id','kind','name','separateFamily','familyId','distinctPlayer','email','phone','playerId','newPlayerName']));
   const current=currentSession(raw,signed).actor;
   coaches.requireFamilyAccess(current);
   if(input.playerId&&coaches.playerProfileRemoved(current,input.playerId))deny('PROFILE_REMOVED',404);
   const result=await directoryCreate(current.email,input);
   coaches.requireFamilyAccess(currentSession(raw,signed).actor);
   if(result.changed)coaches.recordAudit(current,input.kind+'-created',result.record.id,input.familyId ? {familyId:input.familyId} : {});
   return json(200,{record:result.record});
  }
  if(path==='/workspace/api/family-contact'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   if(!familyContact)deny('FAMILY_CONTACT_UNAVAILABLE',503);
   const input=await body(request,['playerId','familyId','expected','contact']);
   validateFamilyContact(input);
   const current=currentSession(raw,signed).actor;
   coaches.requireFamilyAccess(current);
   if(input.playerId&&coaches.playerProfileRemoved(current,input.playerId))deny('PROFILE_REMOVED',404);
   const result=await familyContact(current.email,input);
   coaches.requireFamilyAccess(currentSession(raw,signed).actor);
   if(result.changed)coaches.recordAudit(current,'family-contact-updated',input.familyId,{});
   return json(200,{saved:true});
  }
  if(path==='/workspace/api/family-parent-name'){
   if(request.method!=='POST')deny('METHOD_NOT_ALLOWED',405);
   coaches.requireFamilyAccess(actor);
   if(!familyParentName)deny('FAMILY_NAME_UNAVAILABLE',503);
   const input=validateParentNameInput(await body(request,['familyId','playerId','guardianName','existingFamilyId','separateFamily','email','phone']));
   const current=currentSession(raw,signed).actor;
   coaches.requireFamilyAccess(current);
   if(input.playerId&&coaches.playerProfileRemoved(current,input.playerId))deny('PROFILE_REMOVED',404);
   let result;
   try{result=await familyParentName(current.email,input);}
   catch(error){
    if(error.code!=='PARENT_FAMILY_CHOICE_REQUIRED'||error.status!==409)throw error;
    return json(409,{error:error.code,message:'Choose a family for this player.',candidates:error.candidates});
   }
   finally{coaches.requireFamilyAccess(currentSession(raw,signed).actor);}
   if(result.changed)coaches.recordAudit(current,'family-parent-name-added',result.family.id,{});
   return json(200,{family:result.family});
  }
  if(path==='/workspace/api/parent-contact'&&request.method==='POST'){
   const {sessionId,playerId}=await body(request,['sessionId','playerId']);
   coaches.requireSession(actor,sessionId);
   if(typeof playerId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(playerId))deny('INVALID_PLAYER',400);
   const {sessions}=await overview({});
   const session=sessions.find(s=>s.id===sessionId);
   if(!session?.players.some(p=>p.playerId===playerId))deny('PLAYER_NOT_IN_SESSION',403);
   const contact=await familyLedger.parentContact(playerId,coaches.full(actor));
   return json(200,{contact});
  }
  if(path==='/workspace/api/family'&&request.method==='POST'){
   coaches.requireFamilyAccess(actor);
   const {familyId,view}=await body(request,['familyId','view']);
   if(typeof familyId!=='string'||!/^rec[A-Za-z0-9]{14}$/.test(familyId))deny('INVALID_FAMILY',400);
   if(view!==undefined&&view!=='profile')deny('INVALID_REQUEST',400);
   const history=view!=='profile';
   const family=await familyLedger.detail(familyId,{history});
   const profileActor=currentSession(raw,signed).actor;
   coaches.requireFamilyAccess(profileActor);
   if(!family)deny('FAMILY_NOT_FOUND',404);
   for(const player of family.playerProfiles||[]){
    player.notes=coaches.notes(profileActor,{playerId:player.id}).map(note=>({category:note.category,body:note.body,updatedAt:note.updated_at}));
   }
   if(!history)return json(200,{family,historyDeferred:true});
   if(family.playerProfiles?.length){
    const today=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(clock());
    const roster=await overview({});
    const current=currentSession(raw,signed).actor;
    coaches.requireFamilyAccess(current);
    const {sessions}=coaches.scope(current,roster);
    const profiles=new Map(family.playerProfiles.map(player=>[player.id,player]));
    for(const player of profiles.values())player.attendance=[];
    for(const session of sessions){
     if(!session.date||session.date>today||session.status==='Cancelled')continue;
     for(const entry of session.players){
      const player=profiles.get(entry.playerId);
      if(player && ['Present','Absent','Not marked'].includes(entry.actualAttendance||'Not marked')){
       player.attendance.push({date:session.date,time:session.time,location:session.location,label:session.label,status:entry.actualAttendance||'Not marked'});
      }
     }
    }
    for(const player of profiles.values())player.attendance.sort((a,b)=>b.date.localeCompare(a.date));
   }
   return json(200,{family});
  }
  if(path==='/workspace/api/desk'&&request.method==='GET')return json(200,await openingDesk(request,raw,signed));
  if(path==='/workspace/api/audit'&&request.method==='GET')return json(200,{events:coaches.audit(actor)});
  if(path==='/workspace/api/users'&&request.method==='GET')return json(200,{users:coaches.users(actor),credentials:auth.credentialSummary(actor)});
  if(path==='/workspace/api/coaching-team'&&request.method==='GET')return json(200,{coaches:coaches.coachingTeam(actor)});
  if(coaches.programmes && path==='/workspace/api/programmes' && request.method==='GET'){
   if(!coaches.full(actor))deny('OWNER_ONLY');
   return json(200,coaches.programmes.list(actor));
  }
  if(request.method!=='POST')deny('NOT_FOUND',404);
  if(coaches.markCampAttendance && path==='/workspace/api/camp-attendance'){
   const input=await body(request,['requestId','sessionId','playerId','attendanceId','expectedVersion','status']);
   return json(200,coaches.markCampAttendance(currentSession(raw,signed).actor,input));
  }
  if(coaches.rosterEditor && path.startsWith('/workspace/api/roster-')){
   const action=path.slice('/workspace/api/roster-'.length);
   const keys=new Map([
    ['options',['sessionId']],
    ['add',['sessionId','requestId','name','age','playerId']],
    ['remove',['sessionId','requestId','attendanceId','playerId','expectedVersion']],
    ['restore',['sessionId','requestId','attendanceId','playerId','expectedVersion']]
   ]).get(action);
   if(!keys)deny('NOT_FOUND',404);
   const input=await body(request,keys);
   return json(200,coaches.rosterEditor[action](currentSession(raw,signed).actor,input));
  }
  if(coaches.programmes && path.startsWith('/workspace/api/programmes/')){
   const action=path.slice('/workspace/api/programmes/'.length);
   const authorize=current=>{
    if(action==='registrations'&&coaches.full(current))return;
    if(['payments','record-payment','draft'].includes(action)&&current.role==='admin'&&current.familyAccess)return;
    coaches.owner(current);
   };
   authorize(actor);
   const keys=new Map([
     ['save',['id','expectedVersion','requestId','terms']],
     ['preview',['id','expectedVersion']],
     ['publish',['id','expectedVersion','requestId']],
     ['withdraw',['id','expectedVersion','requestId']],
     ['registrations',['id']],
     ['draft',['programmeId','bookingId']],
     ['retry-draft',['programmeId','bookingId']],
     ['payments',['programmeId','bookingId']],
     ['record-payment',['programmeId','bookingId','requestId','expectedVersion','amountCents','method']],
     ['void-payment',['programmeId','bookingId','requestId','expectedVersion','paymentId','reason']],
     ['resolve',['programmeId','id','decision']]
   ]).get(action);
   if(!keys)deny('NOT_FOUND',404);
   const input=await body(request,keys);
   const fresh=currentSession(raw,signed).actor;
   authorize(fresh);
   return json(200,coaches.programmes[action](fresh,input));
  }
  // Opt-in for independently provisioned workspaces. The ordinary session,
  // CSRF, request size and rate checks above also apply to this command.
  if(path==='/workspace/api/sessions/create'&&coaches.createDatedSession){
   const input=await body(request,['requestId','title','date','startTime','endTime','venue','capacity']);
   const fresh=currentSession(raw,signed).actor;
   coaches.owner(fresh);
   return json(200,coaches.createDatedSession(fresh,input));
  }
  if(path==='/workspace/api/logout'){await body(request,[]);auth.logout(raw);return forgetGoogle(json(200,{signedOut:true},{'Set-Cookie':'__Host-ss_staff=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'}));}
  if(path==='/workspace/api/coaching-team/notes'){const v=await body(request,['email']);return json(200,{notes:coaches.coachingNotes(actor,v.email)});}
  if(path==='/workspace/api/refresh'){
   await body(request,[]);familyLedger?.invalidateDirectory?.();sessionBooks?.invalidate?.({keepLastChecked:true});
   return json(200,await readDesk(raw,signed,{refresh:true,full:fullDesk}));
  }
  if(path==='/workspace/api/session'){
   const {sessionId}=await body(request,['sessionId']);coaches.requireSession(actor,sessionId);
   const roster=coaches.hasSessionAssessment(sessionId)?await overview({}):null;
   const current=currentSession(raw,signed).actor;
   return json(200,{plan:coaches.plan(current,sessionId),notes:coaches.notes(current,{sessionId}),
    ...(roster?{assessmentCues:coaches.sessionAssessmentCues(current,sessionId,roster)}:{})});
  }
  if(path==='/workspace/api/notes/save'){
   const v=await body(request,['id','playerId','sessionId','category','body','reviewDate','expectedVersion','goal']);coaches.requireSession(actor,v.sessionId);const data=await overview({}),s=data.sessions.find(s=>s.id===v.sessionId);if(!s||!v.id&&v.playerId&&!s.players.some(p=>p.playerId===v.playerId))deny('PLAYER_NOT_IN_SESSION',403);return json(200,{note:coaches.saveNote(actor,v)});
  }
  if(path==='/workspace/api/notes/archive'){const v=await body(request,['id','expectedVersion']);return json(200,coaches.archiveNote(actor,v));}
  if(path==='/workspace/api/plans/save'){const v=await body(request,['sessionId','content','expectedVersion']);coaches.requireSession(actor,v.sessionId);const data=await overview({});if(!data.sessions.some(s=>s.id===v.sessionId))deny('SESSION_NOT_FOUND',404);return json(200,{plan:coaches.savePlan(actor,v)});}
  if(['/workspace/api/diagrams/list','/workspace/api/diagrams/save','/workspace/api/diagrams/archive'].includes(path)){
   const allowed=path.endsWith('/list')?['sessionId']:path.endsWith('/save')?['id','sessionId','title','content','expectedVersion']:['id','sessionId','expectedVersion'];
   const v=await body(request,allowed);coaches.requireSession(actor,v.sessionId);const data=await overview({});if(!data.sessions.some(s=>s.id===v.sessionId))deny('SESSION_NOT_FOUND',404);
   if(path.endsWith('/list'))return json(200,{diagrams:coaches.diagrams(actor,v.sessionId)});
   if(path.endsWith('/save'))return json(200,{diagram:coaches.saveDiagram(actor,v)});
   return json(200,coaches.archiveDiagram(actor,v));
  }
  if(path==='/workspace/api/tasks/save'){const v=await body(request,['id','title','sessionId','dueDate','status','expectedVersion']);return json(200,{tasks:coaches.saveTask(actor,v)});}
  if(path==='/workspace/api/assessments/list'){
   await body(request,[]);return json(200,coaches.assessmentDesk(currentSession(raw,signed).actor));
  }
  if(path==='/workspace/api/assessments/get'){
   const {id,view}=await body(request,['id','view']),fresh=()=>currentSession(raw,signed).actor;
   if(view!==undefined && view!=='capture')deny('INVALID_ASSESSMENT',400);
   if(view==='capture')return json(200,coaches.assessment(fresh(),id,undefined,true));
   coaches.requireAssessment(fresh(),id);
   let roster;
   try{roster=await overview({});}catch{
    return json(200,{...coaches.assessment(fresh(),id),bookedSessionsUnavailable:true});
   }
   return json(200,coaches.assessment(fresh(),id,roster));
  }
  if(path==='/workspace/api/assessments/capture'){
   const input=await body(request,['id','expectedVersion','moment']);
   return json(200,coaches.captureMoment(currentSession(raw,signed).actor,input));
  }
  if(path==='/workspace/api/assessments/practice'){
   const v=await body(request,['sessionId','caseId','trainingId','expectedVersion','practiceRevision','practiceSuccess','practiceTotal','delivered']);
   coaches.requireSession(actor,v.sessionId);
   const roster=await overview({});
   return json(200,coaches.saveAssessmentPractice(currentSession(raw,signed).actor,v,roster));
  }
  if(path==='/workspace/api/assessments/save'){
   const input=await body(request,['id','requestId','expectedVersion','playerId','lead','packet','approve']);
   const fresh=()=>currentSession(raw,signed).actor;
   const old=input.id?coaches.assessment(fresh(),input.id):null;
   let roster,registered;
   const needsSession=changedAssessmentBookings(input.packet?.training,old?.packet.training).length>0;
   const needsProfile=!fresh().familyAccess && Array.isArray(input.packet?.evidence) && input.packet.evidence.some(e=>e?.logId);
   if(!old||needsSession||needsProfile){
    roster=await overview({});
    const current=fresh();
    if(!old&&current.familyAccess&&!roster.sessions.some(s=>s.players?.some(p=>p.playerId===input.playerId))){
     registered=await familyLedger?.registeredPlayers?.()||[];
    }
   }
   return json(200,coaches.saveAssessment(fresh(),input,{roster,registered}));
  }
  if(path==='/workspace/api/resources/list'){await body(request,[]);return json(200,{resources:coaches.resources(actor)});}
  if(path==='/workspace/api/resources/save'){const v=await body(request,['id','requestId','title','url','kind','topic','notes','favourite','expectedVersion']);return json(200,{resource:coaches.saveResource(actor,v)});}
  if(path==='/workspace/api/resources/archive'){const v=await body(request,['id','expectedVersion']);return json(200,coaches.archiveResource(actor,v));}
  if(path==='/workspace/api/drills/list'){await body(request,[]);return json(200,{drills:coaches.drills(actor)});}
  if(path==='/workspace/api/drills/save'){
   const v=await body(request,['id','requestId','title','skill','minutes','target','setup','coaching','progression','equipment','diagram','expectedVersion']);
   return json(200,{drill:coaches.saveDrill(actor,v)});
  }
  if(path==='/workspace/api/drills/archive'){const v=await body(request,['id','expectedVersion']);return json(200,coaches.archiveDrill(actor,v));}
  if(path==='/workspace/api/users/save'){const v=await body(request,['email','name','role','active','expectedVersion']);return json(200,{users:coaches.saveUser(actor,v)});}
  if(path==='/workspace/api/users/invite'){const v=await body(request,['email']);return json(200,auth.issueInvite(actor,v.email));}
  if(path==='/workspace/api/assign'){const v=await body(request,['email','sessionId','assigned']);coaches.requireSession(actor,v.sessionId);const data=await overview({},actor);if(!data.sessions.some(s=>s.id===v.sessionId))deny('SESSION_NOT_FOUND',404);return json(200,coaches.assign(actor,v));}
  if(path==='/workspace/api/legacy-notes'){await body(request,[]);if(!coaches.full(actor))deny();const notes=await legacyNotes();if(!coaches.full(currentSession(raw,signed).actor))deny();return json(200,{notes});}
  if(path==='/workspace/api/attendance/status'){
   const {commandId}=await body(request,['commandId']);
   if(typeof commandId!=='string'||!/^[A-Za-z0-9_-]{16,100}$/.test(commandId))deny('INVALID_ATTENDANCE_CHANGE',400);
   const status=coaches.attendanceSaveStatus(currentSession(raw,signed).actor,commandId);
   if(status.state==='pending')return json(200,status);
   // A confirmation describes the original write. Restore the latest mark when a later coach changed it.
   const snapshot=await overview({lastChecked:true});
   const {sessionId,playerId,attendanceId}=status.command;
   coaches.requireSession(currentSession(raw,signed).actor,sessionId);
   const seat=snapshot.sessions.find(s=>s.id===sessionId)?.players.find(p=>p.playerId===playerId&&p.attendanceId===attendanceId);
   if(!seat)deny('ATTENDANCE_COMMAND_NOT_FOUND',404);
   const latest=seat.actualAttendance||'Not marked';
   return json(200,status.state==='confirmed'?{...status,status:latest}:{...status,currentStatus:latest});
  }
  if(path==='/workspace/api/attendance'){
   const submitted=await body(request,['commandId','sessionId','attendanceId','playerId','status','expectedStatus']);
   const startingActor=currentSession(raw,signed).actor;
   coaches.requireSession(startingActor,submitted.sessionId);attendance.assertWritable?.();
   const v=validateAttendanceCommand(submitted);
   const release=coaches.trackAttendanceSave?.(startingActor,v);
   const seat={sessionId:v.sessionId,playerId:v.playerId,attendanceId:v.attendanceId};
   try{
    await writeAccepted?.();
    const authorized=currentSession(raw,signed).actor;
    coaches.requireSession(authorized,v.sessionId);
    const previous=coaches.attendanceSaveStatus?.(authorized,v.commandId);
    if(previous?.state==='failed')return json(409,{error:previous.error,message:previous.message,...(previous.currentStatus?{currentStatus:previous.currentStatus}:{})});
    const snapshot=await overview({lastChecked:true});
    let session=snapshot.sessions.find(row=>row.id===v.sessionId);
    let player=session?.players.find(p=>p.playerId===v.playerId&&p.attendanceId===v.attendanceId);
    if(snapshot.rosterLastChecked&&!player){
     session=(await overview({refresh:true})).sessions.find(row=>row.id===v.sessionId);
     player=session?.players.find(p=>p.playerId===v.playerId&&p.attendanceId===v.attendanceId);
    }
    const currentActor=currentSession(raw,signed).actor;
    coaches.requireSession(currentActor,v.sessionId);
    if(previous?.state==='confirmed'){
     if(!player)deny('ATTENDANCE_IDENTITY_CHANGED',409);
     const status=player.actualAttendance||'Not marked';
     return json(200,{saved:true,duplicate:true,status,...(status!==v.status?{superseded:true}:{})});
    }
    const result=await attendance.save(currentActor,v,session);
    updateAttendance({...seat,status:result.status});
    coaches.finishAttendanceSave?.(v,{state:'confirmed',status:result.status});
    return json(200,result);
   }catch(error){
    const code=error.code,mark=error.currentStatus;
    if(error instanceof Error&&error.status>=400&&error.status<500&&error.status!==429){
     const messages={
      ACCESS_DENIED:'You no longer have access to this roster entry.',
      SIGN_IN_REQUIRED:'Sign in again to check this attendance mark.',
      SESSION_NOT_STARTED:'Attendance opens on the session day.',
      ATTENDANCE_IDENTITY_CHANGED:'The player or session changed. Check the current roster.',
      FAMILY_TRANSFER_IN_PROGRESS:'Finish the player’s family move before recording attendance for this session.',
      ATTENDANCE_BILLING_REVIEW:'Ask the owner to review this roster entry in Books, then mark attendance again.'
     };
     const conflict=code==='ATTENDANCE_CHANGED'&&['Present','Absent','Not marked'].includes(mark);
     const message=conflict?'Attendance changed to '+mark.toLowerCase()+'. Review the current mark before changing it.':messages[code]||'The mark could not be saved. Review the current roster.';
     if(conflict)updateAttendance({...seat,status:mark});
     coaches.finishAttendanceSave?.(v,{state:'failed',error:code,message,...(conflict?{currentStatus:mark}:{})});
     if(conflict)return json(409,{error:code,currentStatus:mark,message});
    }
    throw error;
   }finally{release?.();sessionBooks?.invalidate?.();}
  }
  deny('NOT_FOUND',404);
 }catch(e){const {code,status,retryable}=logFailure(e,id);return json(status,{error:code,requestId:id,retryable,message:matchLogMessages[code]||({FAMILY_TRANSFER_IN_PROGRESS:'Finish the player’s family move, then try again.',MATCH_INQUIRY_UNAVAILABLE:'This email is unavailable for Match Analysis intake.',MATCH_ALREADY_LINKED:'This inquiry is already linked to a different player. Reopen it to review the saved card.',MATCH_INTAKE_CHANGED:'Someone updated this intake. Reopen it before saving your changes.',INVALID_MATCH_INTAKE:'Check the Match Analysis details and try again.',DIRECTORY_PLAYER_LINKED:'This player already belongs to a family. Open their player profile to move them.',DIRECTORY_PLAYER_EXISTS:'A player with this name already exists. Review the matches before creating a player.',DIRECTORY_CREATE_CONFLICT:'This save was already used for different details. Refresh the list before trying again.',DIRECTORY_CREATE_UNAVAILABLE:'Coach Desk could not confirm the new record. Retry with the same name.',PARENT_CONTACT_CONFLICT:'The selected family already has a different email or phone. Clear those fields to use the saved contact, or choose the correct family.',FAMILY_CONTACT_CHANGED:'The family contact changed while you were editing. Reopen it to review the latest details.',FAMILY_CONTACT_UNAVAILABLE:'Coach Desk could not confirm the contact update. Retry the same save.',INVALID_FAMILY_EMAIL:'Enter a valid email address.',INVALID_FAMILY_PHONE:'Enter a valid phone number.',INVALID_PARENT_NAME:'Enter a parent name of up to 120 characters on one line.',FAMILY_PARENT_NAME_CHANGED:'A parent name is already saved. Refresh to see the current family card.',FAMILY_NAME_UNAVAILABLE:'Coach Desk could not confirm the parent name. Please try again.',FAMILY_LINK_UNAVAILABLE:'Coach Desk could not confirm the family link. Please try again.',INCONSISTENT_FAMILY_LINK:'The family link changed. Refresh to see the current player record.',PLAYER_NOT_FOUND:'This player is no longer available.',FAMILY_NOT_FOUND:'This family is no longer available.',INVALID_PAYMENT:'Enter a valid payment amount, method and received date. E-transfers also need the bank reference.',PAYMENT_ALREADY_EXISTS:'This transfer reference already exists in Airtable. Check the existing receipt.',PAYMENT_LEDGER_CHANGED:'The booking balance or family link changed. Refresh and review the ledger.',PAYMENT_PENDING:'The payment could not be confirmed. Use Finish recording to check the same payment again.',PAYMENT_CONFLICT:'This receipt request has changed. Refresh the balance before continuing.',PAYMENT_DISABLED:'Payment recording is unavailable.',SIGN_IN_REQUIRED:'Sign in to open your coach workspace.',ACCESS_DENIED:'Your account does not have permission for this record.',OWNER_ONLY:'Only the owner can manage account access.',ROSTER_UNAVAILABLE:'Adding players is temporarily unavailable. Please try again.',INVALID_ROSTER_PLAYER:'Choose a player, attendance type and valid session price.',ROSTER_SESSION_UNAVAILABLE:'This session is unavailable or cancelled.',ROSTER_RATE_CHANGED:'The session price changed. Refresh the roster and try again.',ROSTER_RATE_REVIEW:'This session already has attendance. Set its rate and review the existing bookings in Airtable first.',DELETED_PROFILE_NOT_FOUND:'This profile is no longer in Deleted profiles. Open the list again.',PROFILE_DELETION_CHANGED:'This player was deleted again. Open Deleted profiles to review the latest deletion.',ROSTER_PLAYER_UNAVAILABLE:'This player is unavailable. Refresh and try again.',ROSTER_FAMILY_CONFLICT:'Check the player’s family link before adding them.',ROSTER_CONFLICT:'This player already has a roster record that needs review.',ROSTER_BOOKING_CONFLICT:'This player has overlapping bookings. Review them before adding another.',ROSTER_ENROLLMENT_CONFLICT:'This player has overlapping recurring enrollments. Review them first.',ROSTER_NOT_RECURRING:'Permanent enrollment is available for repeating weekly sessions.',ROSTER_REQUEST_REUSED:'This request changed while saving. Refresh and try again.',INVALID_GOAL:'Check the goal status, success measure and practice evidence.',INVALID_GOAL_DRILL:'Choose an available drill from your archive.',NOTE_CHANGED:'This note changed. Reload it before saving.',PLAN_CHANGED:'Another coach updated this plan. Reload before saving.',DIAGRAM_CHANGED:'Another coach updated this diagram. Reload it before saving.',DIAGRAM_ARCHIVED:'This diagram was archived. Reload the session diagrams.',DIAGRAM_LIMIT:'This session already has 20 diagrams. Archive an unused diagram before adding another.',INVALID_DIAGRAM:'Check the diagram title, pieces and phases before saving.',INVALID_RESOURCE_URL:'Use a full HTTPS link without a username or password.',INVALID_RESOURCE:'Check the title, link and resource details.',RESOURCE_CHANGED:'This link changed. Refresh before editing.',RESOURCE_ARCHIVED:'This link was archived. Refresh your collection.',RESOURCE_REQUEST_REUSED:'This save could not be repeated. Refresh to review the saved link.',RESOURCE_URL_EXISTS:'You already saved this link. Find it in your collection to edit it.',RESOURCE_LIMIT:'Your collection has 300 links. Archive an unused link first.',DRILL_CHANGED:'This saved drill changed. Reload your archive before saving.',DRILL_ARCHIVED:'This drill was archived. Reload your archive.',DRILL_REQUEST_REUSED:'This save reference was already used for a different drill draft. Reload the archive before continuing.',DRILL_LIMIT:'Your archive has 200 active drills. Archive an unused drill before adding another.',INVALID_DRILL:'Check the title, setup, stage and a whole-number duration from 1 to 120 minutes.',ATTENDANCE_WRITES_DISABLED:'Attendance saving is currently paused. You can still view the roster.',ATTENDANCE_CHANGED:'Attendance changed. Refresh the roster before marking it again.',ATTENDANCE_BILLING_REVIEW:'Ask the owner to review this roster entry in Books, then mark attendance again.',ATTENDANCE_SYNC_PENDING:'The attendance update is pending verification. Refresh before retrying.',INVITE_EXPIRED:'This setup link has expired or was already used. Ask the owner for a new link.',SESSION_NOT_STARTED:'Actual attendance can be marked on the session day.',SIGN_IN_FAILED:'Sign-in could not be verified. Use your registered passkey and approved email.',PASSKEY_VERIFICATION_FAILED:'Your device did not verify the passkey. Try again.',ACCOUNT_ALREADY_ENROLLED:'This account already has a passkey. Please sign in.'})[code]||'We could not complete that action. Refresh and try again.'});}};
}
