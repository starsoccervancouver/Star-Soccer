const test=require('node:test');
const assert=require('node:assert/strict');
const {openStore}=require('../private-attendance/sqlite-store.mjs');
const {importSnapshot}=require('../private-attendance/native-ledger.mjs');
const {createNativeWorkerRouting}=require('../private-attendance/native-worker-routing.mjs');
const {createSharedLedgerQueue}=require('../private-attendance/shared-ledger-queue.mjs');
const {classifyMessage}=require('../private-attendance/gmail-message.mjs');
const {runDraftJob}=require('../private-attendance/draft-job.mjs');

const base='app11111111111111', day='2026-12-19', now=Date.parse(day+'T18:00:00Z');
const since='2026-12-01T00:00:00Z', ref='SS-CAMP-SYNTHETIC-0001', originalId='1111222233334444';
const dates=['2026-12-23','2026-12-24'], sessionIds=['rec11111111111111','rec22222222222222'];
const keys=dates.map(date=>'winter-christmas-pm:'+date);

function formMessage(id=originalId){
 const body=['Registration version: SS-CAMP-DROPIN-V1','Client reference: '+ref,
  'Player name: Synthetic','Player age: 9','Previously attended Star Soccer: No',
  'Parent name: Synthetic Parent','email: synthetic@example.test','Price CAD: 120',
  'Training: Winter camps · Winter Camp — Week 1 · 12:30–3:30 PM','Booking type: Drop-in · 2 days · Afternoon',
  'Location: Kitsilano Turf','Payment status: Instructions in confirmation email; no payment collected',
  'Camp week ID: christmas','Camp slot: pm','Covered dates: '+dates.join(', '),'Camp session keys: '+keys.join('; ')]
  .map(field=>field.replace(': ',':\r\n')).join('\r\n\r\n\r\n');
 return {id,threadId:id,internalDate:String(now),labelIds:['INBOX'],
  payload:{mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')},headers:[
   {name:'From',value:'noreply@formspree.io'},{name:'Subject',value:'Star Soccer camp registration | Winter Camp | '+ref},
   {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=formspree.io'}]}};
}
function form(id=originalId){
 const event=classifyMessage(formMessage(id),{},'owner@example.test');
 assert.equal(event.form,true);
 return event;
}

// Real native SQL import, link maintenance, billing projection and mailbox queue.
// The only external service in this test is a fake Gmail account with no send API.
function snapshot(second={}){
 const sessions='Dated Attendance (internal)',regs='Website Registrations',tables=[];
 function table(name,columns,records=[]){
  const fields=columns.map(name=>({name,id:name,type:name.endsWith(' CAD')?'currency':'singleLineText'}));
  tables.push({id:name,name,fields,primaryFieldId:columns[0],expected:records.length,records});
 }
 function link(from,field,to,reverse){
  for(const [name,id,target,inverse] of [[from,field,to,reverse],[to,reverse,from,field]]){
   tables.find(t=>t.name===name).fields.push({id,name:id,type:'multipleRecordLinks',
    config:{linkedTableId:target,inverseLinkFieldId:inverse}});
  }
 }
 table('Families',['Family','Guardian name','Email','Secondary guardian email','Contact status']);
 table('Players',['Player','Player status','Source player ID','Age']);
 table(regs,['utm_campaign','utm_source','utm_medium','Visit ID','Landing page path','Reference','Source Gmail ID','Received at','Parent email','Child','Registration kind','Status','Age',
  'Player history at registration','Requested option','Weekday','Next session date','Processing notes','Camp session keys','Confirmation Gmail ID']);
 table('Bookings',['Original landing page','Original traffic source','Original visit ID','Booking reference','Source booking ID','Booking type','Booking status','Charge review','Charge CAD',
  'Agreed per-visit CAD','Start date','Covered dates','Accepted date']);
 table('Attendance',['Attendance entry','Source coverage key','Coverage state','Coverage approved','Session date','Attendance status']);
 table(sessions,['Session','Source session ID','Session status','Date','Venue','Time','Capacity','Expected headcount (owner reported)','Session rate CAD'],
  dates.map((date,i)=>({id:sessionIds[i],createdTime:day,cellValuesByFieldId:{Session:'Winter Camp',
   'Source session ID':keys[i],'Session status':'Confirmed',Date:date,Venue:'Kitsilano Turf',Time:'12:30–3:30 PM',
   Capacity:1,'Session rate CAD':60,...(i===1?second:{})}})));
 table('Email Intake',['Message ID','Source','Sender','Subject','Received date','Kind','Review','Gmail thread ID',
  'Original message link','Next action','Parent email','Parent name','Player name','Requested training','Web client reference','Body excerpt']);
 table('Email Draft Log',['Email key','Email kind','Source record','Status','Review detail','Recipient','Gmail draft ID','Gmail thread ID','Sent Gmail ID']);
 table('Email Templates',['Template','Version','HTML'],[{id:'template',createdTime:day,cellValuesByFieldId:{
  Template:'Camp Email Master',Version:'REVIEW05 / Pro-D',HTML:'<img src="logo"><h1>{{CAMP_TITLE}}</h1><img src="field"><p>Thanks for registering! {{PLAYER_NAMES}}</p><p>The fee is {{PRICE_PER_PLAYER}}</p><p>Thanks,<br>Romeo</p><img src="signature">'}}]);
 for(const name of ['Payments','Payment Allocations','Recurring Enrollments','RSVP Reminders'])table(name,['Name']);
 for(const name of ['Players',regs,'Bookings','Email Intake'])link(name,'Family','Families',name);
 for(const name of [regs,'Bookings','Attendance'])link(name,'Player','Players',name);
 for(const name of [regs,'Attendance'])link(name,'Booking','Bookings',name);
 link('Attendance',regs,regs,'Attendance');
 link('Attendance','Session',sessions,'Attendance');
 link('Bookings','First session',sessions,'Bookings');
 return {base,checked:day,tables};
}

function fixture(t,{second,baseId=base}={}){
 const db=openStore();
 t.after(()=>db.close());
 importSnapshot(db,snapshot(second));
 const connect=()=>createNativeWorkerRouting(db,()=>day,{baseId,clock:()=>now,placementSince:since});
 const native=connect();
 const rows=(table,fields)=>native.call('ledger-rows',{table,fields});
 const count=kind=>db.get('SELECT COUNT(*) AS n FROM ol_record WHERE kind=?',kind).n;
 const queued=[];
 async function assertPlaced(){
  const [player]=await rows('players',['Family','Player']);
  const [registration]=await rows('registrations',['Booking','Family','Player','Reference','Source Gmail ID']);
  const [booking]=await rows('bookings',['Attendance','Player','Family','Charge CAD','Verified applied CAD','Booking reference']);
  assert.equal(player.fields.Player,'Synthetic');
  assert.equal(player.fields.Family.length,1);
  assert.equal(registration.fields.Reference,ref);
  assert.equal(registration.fields['Source Gmail ID'],originalId);
  assert.deepEqual(registration.fields.Booking,[booking.id]);
  assert.equal(booking.fields['Booking reference'],ref);
  assert.equal(booking.fields['Charge CAD'],120);
  assert.equal(booking.fields['Verified applied CAD'],0);
  for(const row of [registration,booking]){
   assert.deepEqual(row.fields.Player,[player.id]);
   assert.deepEqual(row.fields.Family,player.fields.Family);
  }
  const roster=await native.call('ledger-roster',{baseId:base});
  assert.equal(roster.source,'Coach Desk');
  for(const [i,id] of sessionIds.entries()){
   const session=roster.sessions.find(s=>s.id===id);
   assert.equal(session.date,dates[i]);
   assert.equal(session.players.length,1);
   assert.equal(session.players[0].playerId,player.id);
   assert.ok(booking.fields.Attendance.includes(session.players[0].attendanceId));
  }
  assert.equal(booking.fields.Attendance.length,2);
  assert.deepEqual(['Families','Players','Website Registrations','Bookings','Attendance','Payments'].map(count),[1,1,1,1,2,0]);
  return booking.id;
 }
 const receive=(id=originalId,worker=native)=>worker.mailboxEvent(form(id),{
  confirmedDraftFlow:true,campPlacementSince:since,now:new Date(now),
  queueConfirmation:async()=>queued.push(await assertPlaced())
 });
 const drafts=[],storage=createSharedLedgerQueue(db);
 const mail={
  registrationSource:async id=>id===originalId?form():null,prior:async()=>false,
  getDraft:async id=>drafts.find(d=>d.id===id),
  async create(candidate){
   assert.equal(candidate.id,await assertPlaced());
   assert.equal(candidate.kind,'Confirmation');
   assert.equal(candidate.to,'synthetic@example.test');
   assert.doesNotMatch(candidate.subject,/SSMAIL-|SS-CAMP-/i);
   assert.match(candidate.html,/2026-12-23.*2026-12-24/s);
   assert.match(candidate.html,/120\.00/);
   assert.match(candidate.html,/signature/);
   const draft={id:'r-1000000',message:{threadId:'aaaaaaaaaaa1',internalDate:String(now)}};
   drafts.push(draft);
   return draft;
  }
 };
 async function draftJob(){
  await storage.put('mail-drafts:auto-formspree-since:v1',Date.parse(since));
  await runDraftJob({db:connect().ledger,storage,mail,now,bookingMailOnly:true});
 }
 return {db,connect,native,rows,count,queued,receive,assertPlaced,drafts,draftJob,mail};
}

test('owner retry reads one original from Gmail and authenticates it again, even after the seat reopens',async t=>{
 const {createCloudMail}=require('../private-attendance/gmail-cloud.mjs');
 const {STAR_SOCCER_OWNER}=require('../private-attendance/deployment-config.mjs');
 const f=fixture(t,{second:{'Session status':'Cancelled'}});
 assert.equal((await f.receive()).status,'review');
 assert.equal((await f.receive('1111222233335555')).status,'review');
 assert.equal(f.count('Email Intake'),1);
 await f.native.ledger.save('sessions',{'Session status':'Confirmed'},{id:sessionIds[1]});
 const memory=new Map(),storage={get:k=>memory.get(k),put:(k,v)=>memory.set(k,v),delete:k=>memory.delete(k),
  transaction:async fn=>fn(storage),setAlarm:()=>{}};
 const env={COOKIE_KEY:'fixture-only',LEDGER_DATA_PROVIDER:'native',AIRTABLE_CONFIG:JSON.stringify({baseId:base}),
  CAMP_AUTO_PLACE_SINCE:since};
 let authentic=false,refreshes=0;
 const fetchFn=async(url,options)=>{
  const {hostname,pathname}=new URL(url);
  if(hostname==='oauth2.googleapis.com')return Response.json({access_token:'fixture',refresh_token:'fixture',scope:'https://www.googleapis.com/auth/gmail.modify'});
  assert.equal(hostname,'gmail.googleapis.com');
  assert.equal(options.method||'GET','GET');
  if(pathname.endsWith('/profile'))return Response.json({emailAddress:STAR_SOCCER_OWNER,historyId:'1'});
  if(pathname.endsWith('/labels'))return Response.json({labels:[{id:'x',name:'Payments - Incoming/Deposited'}]});
  assert.ok(pathname.endsWith('/messages/'+originalId));
  const message=formMessage();
  if(!authentic)message.payload.headers.pop();
  return Response.json(message);
 };
 const options={fetchFn,clock:()=>now,nativeLedger:f.native.ledger,nativeEvent:f.native.mailboxEvent,
  onCampPlaced:async()=>{await f.assertPlaced();refreshes++;}};
 assert.throws(()=>createCloudMail(storage,env,{}),/WRONG_LEDGER/);
 assert.throws(()=>createCloudMail(storage,{...env,AIRTABLE_CONFIG:'{"baseId":"another-academy"}'},options),/WRONG_LEDGER/);
 const cloud=createCloudMail(storage,env,options),login=await cloud.handle('start',{labelFiling:true});
 await cloud.handle('finish',{state:new URL(login.url).searchParams.get('state'),browser:login.browser,code:'fixture'});
 const retry=(reference=ref)=>cloud.handle('retry-camp-placement',{messageId:originalId,reference});
 assert.equal((await retry()).status,'review');
 authentic=true;
 assert.equal((await retry(ref+'Z')).status,'review');
 assert.equal(f.count('Bookings'),0);
 assert.equal((await retry()).status,'placed');
 assert.equal(memory.get('mail-drafts:confirmation-pending'),true);
 assert.equal((await retry()).status,'review');
 assert.equal(refreshes,1);
 assert.equal(f.count('Email Intake'),1);
 assert.equal((await f.rows('intake',['Review']))[0].fields.Review,'Matched');
 await f.assertPlaced();
 await f.draftJob();
 assert.equal(f.drafts.length,1);
});

test('committed Coach Desk rosters precede the queue and one unsent draft across repeat deliveries and restarts',async t=>{
 const f=fixture(t);
 assert.equal((await f.receive()).status,'placed');
 assert.deepEqual(f.queued,[await f.assertPlaced()]);
 await f.draftJob();
 assert.equal((await f.receive()).status,'already-placed');
 assert.equal((await f.receive('1111222233335555',f.connect())).status,'already-placed');
 await f.assertPlaced();
 await f.draftJob();
 const logs=await f.rows('draftLog',['Status','Review detail','Gmail draft ID']);
 assert.equal(logs.length,1);
 assert.equal(logs[0].fields.Status,'Draft',logs[0].fields['Review detail']);
 assert.equal(f.drafts.length,1);
 assert.equal(logs[0].fields['Gmail draft ID'],f.drafts[0].id);
});

test('failure inserting the second seat rolls back the complete claim before a clean retry',async t=>{
 const f=fixture(t);
 f.db.run("CREATE TEMP TRIGGER stop_placement AFTER INSERT ON ol_record WHEN NEW.kind='Attendance' AND (SELECT count(*) FROM ol_record WHERE kind='Attendance')=2 BEGIN SELECT RAISE(ABORT,'interrupted second seat'); END");
 await assert.rejects(async()=>f.receive(),/interrupted second seat/);
 assert.deepEqual(['Families','Players','Bookings','Website Registrations','Attendance','Email Draft Log'].map(f.count),[0,0,0,0,0,0]);
 assert.equal(f.queued.length,0);
 f.db.run('DROP TRIGGER stop_placement');
 assert.equal((await f.receive(originalId,f.connect())).status,'placed');
 await f.assertPlaced();
 await f.draftJob();
 assert.equal(f.drafts.length,1);
});

test('a failed committed read leaves one visible and retryable intake even after the draft job runs',async t=>{
 const f=fixture(t),get=f.db.get;
 let interrupt=true;
 f.db.get=(sql,...params)=>{
  if(interrupt&&sql.includes('max(rowid)')&&get("SELECT count(*) AS n FROM ol_record WHERE kind='Bookings'").n){
   interrupt=false;
   throw Error('interrupted read');
  }
  return get(sql,...params);
 };
 assert.equal((await f.receive()).status,'review');
 assert.equal(f.queued.length,0);
 await f.draftJob();
 assert.equal(f.drafts.length,0);
 const [intake]=await f.rows('intake',['Next action','Review']);
 assert.equal(intake.fields.Review,'Needs clarification');
 assert.match(intake.fields['Next action'],/read the saved camp roster/);
 const history=await f.native.call('ledger-automation-history',{baseId:base,query:originalId,actor:{role:'owner',email:'owner@example.test'}});
 assert.deepEqual(history.results[0].retryCampPlacement,{messageId:originalId,reference:ref});
 assert.equal((await f.receive()).status,'placed');
 await f.draftJob();
 await f.assertPlaced();
 assert.equal(f.count('Email Intake'),1);
 assert.equal(f.drafts.length,1);
});

test('a renamed player is never overwritten by a replay of the original source player key',async t=>{
 const f=fixture(t);
 await f.receive();
 const [player]=await f.rows('players',['Player','Family']);
 await f.native.ledger.save('players',{Player:'Renamed Player'},{id:player.id});
 const event={...form('1111222233335555'),reference:ref+'A',subject:'Star Soccer camp registration'};
 const result=await f.native.mailboxEvent(event,{campPlacementSince:since,confirmedDraftFlow:true,now:new Date(now)});
 assert.equal(result.status,'review');
 assert.deepEqual((await f.rows('players',['Player'])).map(p=>p.fields.Player),['Renamed Player']);
 assert.equal(f.count('Bookings'),1);
});

test('another ledger cannot receive the camp or produce a draft',async t=>{
 const f=fixture(t,{baseId:'app22222222222222'});
 await assert.rejects(async()=>f.receive(),/LEDGER_SOURCE_MISMATCH/);
 await assert.rejects(f.native.call('ledger-roster',{baseId:'app22222222222222'}),/ROSTER_SOURCE_MISMATCH/);
 assert.equal(f.queued.length,0);
 for(const name of ['Email Intake','Families','Players','Bookings','Website Registrations','Attendance','Email Draft Log'])assert.equal(f.count(name),0);
});

test('conflicting references, venue and identities never silently change the booking or generate a draft',async t=>{
 const options={campPlacementSince:since,confirmedDraftFlow:true,now:new Date(now)};
 for(const changed of [{campVenue:'Another field'},{subject:'Star Soccer camp registration | SS-CAMP-WRONG'}]){
  const f=fixture(t);
  assert.equal((await f.native.mailboxEvent({...form(),...changed},options)).status,'review');
  assert.equal(f.count('Bookings'),0);
  assert.equal(f.count('Attendance'),0);
 }
 const f=fixture(t);
 await f.receive();
 const event={...form('1111222233335555'),contact:'someone-else@example.test'};
 assert.equal((await f.native.mailboxEvent(event,options)).status,'review');
 await f.draftJob();
 await f.assertPlaced();
 assert.equal(f.drafts.length,0);
 assert.match((await f.rows('draftLog',['Review detail']))[0].fields['Review detail'],/competing original/);
});

test('a restart after commit and before queue acknowledgement recovers without another placement',async t=>{
 const f=fixture(t);
 await assert.rejects(f.native.mailboxEvent(form(),{
  confirmedDraftFlow:true,campPlacementSince:since,now:new Date(now),
  queueConfirmation:async()=>{await f.assertPlaced();throw Error('queue interrupted');}
 }),/queue interrupted/);
 assert.equal(f.count('Email Draft Log'),0);
 assert.equal((await f.receive(originalId,f.connect())).status,'already-placed');
 assert.deepEqual(f.queued,[await f.assertPlaced()]);
 await f.draftJob();
 assert.equal(f.drafts.length,1);
});

test('two families with the same address require a decision before placement',async t=>{
 const f=fixture(t);
 for(const Family of ['First family','Second family']){
  await f.native.ledger.save('families',{Family,Email:'synthetic@example.test'},{key:'Family'});
 }
 assert.equal((await f.receive()).status,'review');
 assert.equal((await f.receive('1111222233335555')).status,'review');
 assert.equal(f.count('Email Intake'),1);
 const [intake]=await f.rows('intake',['Review','Next action','Family']);
 assert.equal(intake.fields.Review,'Needs clarification');
 assert.match(intake.fields['Next action'],/family/i);
 assert.ok(!intake.fields.Family?.length);
 assert.equal(f.queued.length,0);
 assert.deepEqual(['Families','Players','Bookings','Attendance'].map(f.count),[2,0,0,0]);
});

test('a cancellation while checking Gmail blocks the draft even after successful intake',async t=>{
 const f=fixture(t);
 await f.receive();
 f.mail.prior=async()=>{
  await f.native.ledger.save('sessions',{'Session status':'Cancelled'},{id:sessionIds[1]});
  return false;
 };
 await f.draftJob();
 const [log]=await f.rows('draftLog',['Status','Review detail']);
 assert.equal(log.fields.Status,'Review');
 assert.match(log.fields['Review detail'],/cancelled|roster/i);
 assert.equal(f.drafts.length,0);
});

test('full or cancelled second date routes to review with no partial placement',async t=>{
 for(const [second,reason] of [[{'Session status':'Cancelled'},/cancelled/i],[{'Expected headcount (owner reported)':1},/full/i]]){
  const f=fixture(t,{second});
  assert.equal((await f.receive()).status,'review');
  const [intake]=await f.rows('intake',['Review','Next action']);
  assert.equal(intake.fields.Review,'Needs clarification');
  assert.match(intake.fields['Next action'],reason);
  assert.equal(f.queued.length,0);
  assert.equal(f.count('Bookings'),0);
  assert.equal(f.count('Attendance'),0);
 }
});

test('an existing Sent link reconciles once without creating another draft or changing payment',async t=>{
 const f=fixture(t);
 await f.receive();
 const [registration]=await f.rows('registrations',['Reference']);
 const sentId='bbbbbbbbbbbbb1';
 await f.native.ledger.save('registrations',{'Confirmation Gmail ID':sentId,Status:'Confirmed'},{id:registration.id});
 const id=f.db.get("SELECT id FROM ol_record WHERE kind='Website Registrations'").id;
 const record=await f.native.call('ledger-query',{baseId:base,input:{view:'record',id},actor:{role:'owner',email:'owner@example.test'}});
 assert.match(record.details.find(d=>d.field==='Processing notes').value,/recorded from Gmail/);
 assert.match((await f.rows('registrations',['Processing notes']))[0].fields['Processing notes'],/draft pending/);
 f.mail.sent=async(id,to)=>id===sentId&&to==='synthetic@example.test'?id:null;
 await f.draftJob();
 await f.receive();
 await f.draftJob();
 const logs=await f.rows('draftLog',['Status','Sent Gmail ID']);
 assert.deepEqual(logs.map(r=>r.fields),[{Status:'Sent','Sent Gmail ID':sentId}]);
 assert.equal(f.drafts.length,0);
 await f.assertPlaced();
});

function holidayDropIn(){
 const message=formMessage();
 const body=Buffer.from(message.payload.body.data,'base64url').toString()
  .replace('SS-CAMP-DROPIN-V1','SS-CAMP-DROPIN-V2').replaceAll('2026-12-24','2026-12-25');
 message.payload.body.data=Buffer.from(body).toString('base64url');
 const event=classifyMessage(message,{},'owner@example.test');
 assert.equal(event.form,true);
 return event;
}

test('current Dec 25 drop-in quote covers two paid sessions while the V1 quote keeps its holiday exemption',async t=>{
 const {campRequest}=require('../private-attendance/camp-placement.mjs');
 const event=holidayDropIn(),clock=new Date(now);
 const previous={...event,version:'SS-CAMP-DROPIN-V1',quotedPrice:'60'};
 assert.equal(campRequest(previous,clock).price,60);
 assert.equal(campRequest(event,clock).price,120);
 for(const input of [{...event,quotedPrice:'60'},{...event,quotedPrice:undefined},
  {...event,campKeys:keys.join('; ')},{...form(),version:event.version}]){
  assert.equal(campRequest(input,clock),undefined);
 }
 const second={Date:'2026-12-25','Source session ID':'winter-christmas-pm:2026-12-25'};
 const options={confirmedDraftFlow:true,campPlacementSince:since,now:clock};
 const mismatch=fixture(t,{second:{...second,'Session rate CAD':0}});
 assert.equal((await mismatch.native.mailboxEvent(event,options)).status,'review');
 assert.equal(mismatch.count('Bookings'),0);
 const f=fixture(t,{second});
 assert.equal((await f.native.mailboxEvent(event,options)).status,'placed');
 const roster=await f.native.call('ledger-roster',{baseId:base});
 assert.deepEqual(roster.sessions.map(s=>[s.date,s.players[0].kind]),[['2026-12-23','camp'],['2026-12-25','camp']]);
 f.mail.registrationSource=async()=>event;
 f.mail.create=async c=>{
  assert.match(c.html,/2026-12-23.*2026-12-25.*120\.00/s);
  const draft={id:'r-1000000',message:{threadId:'aaaaaaaaaaa1',internalDate:String(now)}};
  f.drafts.push(draft);
  return draft;
 };
 await f.draftJob();
 await f.draftJob();
 assert.equal(f.drafts.length,1);
 const after=createNativeWorkerRouting(f.db,()=>second.Date,{baseId:base,clock:()=>Date.parse('2026-12-25T23:45:00Z')});
 for(const [index,session] of [...roster.sessions].reverse().entries()){
  const seat=session.players[0];
  await after.call('attendance-save',{actor:{email:'owner@example.test',role:'owner'},input:{
   commandId:'attendance-holiday-'+index,sessionId:session.id,attendanceId:seat.attendanceId,playerId:seat.playerId,
   expectedStatus:'Not marked',status:'Present'}});
  const [booking]=await after.call('ledger-rows',{table:'bookings',fields:['Agreed per-visit CAD','Due now CAD','Verified applied CAD']});
  assert.deepEqual(booking.fields,{'Agreed per-visit CAD':60,'Due now CAD':60*(index+1),'Verified applied CAD':0});
 }
 assert.equal(f.count('Payments'),0);
});

test('tagged V2 drop-in survives authenticated Formspree intake and native placement',async t=>{
 const message=formMessage();
 message.payload.headers[1].value=message.payload.headers[1].value.replace(ref,'SS-CAMP-20261221-A100');
 const visit='76543210-1111-4111-8111-123456789012';
 const body=Buffer.from(message.payload.body.data,'base64url').toString()
  .replace(ref,'SS-CAMP-20261221-A100').replace('SS-CAMP-DROPIN-V1','SS-CAMP-DROPIN-V2').replaceAll('2026-12-24','2026-12-25')+
  '\nVisit ID: '+visit+'\nLanding page path: /camps.html\nOriginal traffic source: Paid\nCampaign source (URL tag): facebook\nCampaign medium (URL tag): paid_social\nCampaign name (URL tag): 120253402540120380_120253402540130380';
 message.payload.body.data=Buffer.from(body).toString('base64url');
 const event=classifyMessage(message,{},'owner@example.test');
 const f=fixture(t,{second:{Date:'2026-12-25','Source session ID':'winter-christmas-pm:2026-12-25'}});
 assert.equal((await f.native.mailboxEvent(event,{confirmedDraftFlow:true,campPlacementSince:since,now:new Date(now)})).status,'placed');
 const {fields,ownerWorkflows}=require('../private-attendance/owner-workflows.mjs');
 const data=Object.fromEntries(Object.keys(fields).map(key=>[key,[]]));
 for(const key of ['registrations','bookings'])data[key]=await f.rows(key,fields[key]);
 assert.equal(data.bookings[0].fields['Original visit ID'],visit);
 const report=ownerWorkflows(data,{now,notices:[],calendar:[],desk:{sessions:[]}});
 assert.equal(report.campAds.length,1);
 assert.equal(report.campAds[0].channel,'Facebook');
 assert.equal(report.campAds[0].state,'Unpaid');
});
