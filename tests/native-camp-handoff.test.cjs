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
 table('Bookings',['Billing basis','Original landing page','Original traffic source','Original visit ID','Booking reference','Source booking ID','Booking type','Booking status','Charge review','Charge CAD',
  'Agreed per-visit CAD','Start date','Covered dates','Accepted date','Fixed-price package','Notes','Family reference']);
 table('Attendance',['Session preparation status','Attendance entry','Source coverage key','Coverage state','Coverage approved','Session date','Attendance status','Coach notes']);
 table(sessions,['Session','Source session ID','Session status','Date','Venue','Time','Capacity','Expected headcount (owner reported)','Session rate CAD'],
  dates.map((date,i)=>({id:sessionIds[i],createdTime:day,cellValuesByFieldId:{Session:'Winter Camp',
   'Source session ID':keys[i],'Session status':'Confirmed',Date:date,Venue:'Kitsilano Turf',Time:'12:30–3:30 PM',
   Capacity:1,'Session rate CAD':60,...(i===1?second:{})}})));
 table('Email Intake',['Candidate amount CAD','Message ID','Source','Sender','Subject','Received date','Kind','Review','Gmail thread ID',
  'Original message link','Next action','Parent email','Parent name','Player name','Requested training','Web client reference','Body excerpt']);
 table('Email Draft Log',['Email key','Email kind','Source record','Status','Review detail','Recipient','Gmail draft ID','Gmail thread ID','Sent Gmail ID']);
 table('Email Templates',['Template','Version','HTML'],[{id:'template',createdTime:day,cellValuesByFieldId:{
  Template:'Camp Email Master',Version:'REVIEW05 / Pro-D',HTML:'<img src="logo"><h1>{{CAMP_TITLE}}</h1><img src="field"><p>Thanks for registering! {{PLAYER_NAMES}}</p><p>The fee is {{PRICE_PER_PLAYER}}</p><p>Thanks,<br>Romeo</p><img src="signature">'}}]);
 table('Payments',['Payment reference','Source payment ID','Amount CAD','Payment date','Method','Direction','Verification','Verified by','Family reference','Evidence reference','Payment context']);
 table('Payment Allocations',['Allocation ID','Amount CAD','Review status','Notes','Booking reference']);
 link('Payments','Family','Families','Payments');
 link('Payment Allocations','Payment','Payments','Payment Allocations');
 link('Payment Allocations','Booking','Bookings','Payment Allocations');
 for(const name of ['Recurring Enrollments','RSVP Reminders'])table(name,['Name']);
 for(const name of ['Players',regs,'Bookings','Email Intake'])link(name,'Family','Families',name);
 for(const name of [regs,'Bookings','Attendance'])link(name,'Player','Players',name);
 for(const name of [regs,'Attendance'])link(name,'Booking','Bookings',name);
 link('Attendance',regs,regs,'Attendance');
 link('Attendance','Session',sessions,'Attendance');
 link('Bookings','First session',sessions,'Bookings');
 return {base,checked:day,tables};
}

function fixture(t,{second,baseId=base,readDeposit}={}){
 const db=openStore();
 t.after(()=>db.close());
 importSnapshot(db,snapshot(second));
 const connect=()=>createNativeWorkerRouting(db,()=>day,{baseId,clock:()=>now,placementSince:since,readDeposit});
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

test('native mailbox cycle handles form, label, duplicate history and sender health without Airtable or send',async t=>{
 const {createCloudMail}=require('../private-attendance/gmail-cloud.mjs');
 const {STAR_SOCCER_OWNER:owner}=require('../private-attendance/deployment-config.mjs');
 const f=fixture(t),writes=[],unknown=[],messages=new Map(),drafts=new Map();
 await f.native.ledger.save('templates',{HTML:'<img src="logo"><h1>Registration confirmed {{CAMP_TITLE}}</h1><img src="field"><p>Thanks for registering! {{PLAYER_NAMES}}</p><p>The fee is {{PRICE_PER_PLAYER}}</p><p>Thanks,<br>Romeo</p><td><div class="gmail_signature"><img src="signature"></div></td>'},{id:'template'});
 const form=formMessage();
 form.payload.body.data=Buffer.from(Buffer.from(form.payload.body.data,'base64url').toString().replace('Synthetic','Taylor Example')).toString('base64url');
 messages.set(form.id,form);
 const payment={id:noticeId,threadId:noticeId,labelIds:['incoming'],internalDate:String(now+10000),payload:{mimeType:'text/plain',headers:[
  {name:'From',value:'notify@payments.interac.ca'},{name:'Subject',value:'Interac e-Transfer: Different Sender sent you $120.00. Claim your deposit!'},
  {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=payments.interac.ca'}],
  body:{data:Buffer.from('Message: Pymt for Taylor Example Transfer Details Reference Number: CAFAKE01 Amount: $120.00 (CAD)').toString('base64url')}}};
 messages.set(payment.id,payment);
 let delta={},signature='<div>Saved signoff</div>';
 const fetchFn=async(url,options)=>{
  const {hostname,pathname}=new URL(url),method=options.method||'GET',id=pathname.split('/').pop();
  if(hostname==='oauth2.googleapis.com')return Response.json({access_token:'fixture',refresh_token:'fixture',scope:'https://www.googleapis.com/auth/gmail.modify'});
  if(hostname!=='gmail.googleapis.com'){unknown.push(hostname);throw Error('Unexpected provider');}
  if(method==='POST'&&id==='drafts'){
   const raw=Buffer.from(JSON.parse(options.body).message.raw,'base64url').toString();
   writes.push(raw);
   const mid='0000aaaabbbb000'+writes.length,d={id:'r-100000'+writes.length,message:{id:mid,threadId:mid,labelIds:['DRAFT'],internalDate:String(now),raw:JSON.parse(options.body).message.raw}};
   drafts.set(d.id,d);messages.set(mid,d.message);return Response.json(d);
  }
  if(method==='PUT'&&id==='r-1000001'){
   // Payment arrived before owner approval. The stale unpaid draft
   // must be withdrawn, not sent or replaced with a second confirmation.
   const raw=JSON.parse(options.body).message.raw;
   if(Buffer.from(raw,'base64url').toString().startsWith('To: '+owner+'\r\n')){
    drafts.get(id).message.raw=raw;return Response.json(drafts.get(id));
   }
  }
  if(method==='GET'){
   if(id==='profile')return Response.json({emailAddress:owner,historyId:'1'});
   if(id==='labels')return Response.json({labels:[{id:'incoming',name:'Payments - Incoming'},{id:'deposited',name:'Payments - Incoming/Deposited'}]});
   if(id==='history')return Response.json({historyId:'2',history:[delta]});
   if(id==='messages')return Response.json({});
   if(messages.has(id))return Response.json(messages.get(id));
   if(drafts.has(id))return Response.json(drafts.get(id));
   if(pathname.includes('/settings/sendAs/'))return Response.json({sendAsEmail:owner,isPrimary:true,signature});
  }
  unknown.push(method+' '+pathname);throw Error('Unexpected API call');
 };
 const memory=new Map(),storage={get:k=>memory.get(k),put:(k,v)=>memory.set(k,v),delete:k=>memory.delete(k),
  transaction:fn=>fn(storage),setAlarm:()=>{},list:({prefix,limit})=>new Map([...memory].filter(([k])=>k.startsWith(prefix)).slice(0,limit))};
 const env={COOKIE_KEY:'fixture-only',LEDGER_DATA_PROVIDER:'native',LIVE_EMAIL_SENDS:'false',AIRTABLE_CONFIG:JSON.stringify({baseId:base}),
  CAMP_AUTO_PLACE_SINCE:since,RECEIPT_ISSUE_DATE_FROM:since};
 const open=()=>createCloudMail(storage,env,{clock:()=>now+20000,fetchFn,nativeLedger:f.connect().ledger,nativeEvent:f.connect().mailboxEvent});
 const cloud=open(),login=await cloud.handle('start',{labelFiling:true});
 await cloud.handle('finish',{state:new URL(login.url).searchParams.get('state'),browser:login.browser,code:'fixture'});
 memory.set('scan',{phase:'history',history:'1'});memory.set('filing:progress',{checkedAt:now});
 memory.set('mail-drafts:interac-name-replay:v1','done');memory.set('mail-drafts:auto-formspree-since:v1',Date.parse(since));
 memory.set('mail-drafts:baseline:v1',{at:since,bookings:[],payments:[]});
 const run=async(change)=>{
  delta=change;const worker=open();await worker.cycle();const status=await worker.handle('status');
  assert.deepEqual(unknown,[]);assert.equal(status.error,null);assert.equal(status.draftAutomationError,null);
  return status;
 };
 const arrival=id=>({messagesAdded:[{message:{id}}]});
 await run(arrival(originalId));assert.equal(writes.length,1);
 await run(arrival(originalId));await run(arrival(noticeId));
 assert.equal(f.count('Bookings'),1);assert.equal(f.count('Payments'),0);assert.equal(writes.length,1);
 payment.labelIds.push('deposited');
 const label={labelsAdded:[{message:{id:noticeId},labelIds:['deposited']}]};
 await run(label);await run(label);assert.equal(writes.length,2);
 assert.ok(Buffer.from(drafts.get('r-1000001').message.raw,'base64url').toString().startsWith('To: '+owner+'\r\n'));
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),1);
 assert.equal((await f.rows('bookings',['Verified applied CAD']))[0].fields['Verified applied CAD'],120);
 for(const [i,raw] of writes.entries()){
  assert.ok(raw.startsWith('From: '+owner+'\r\nTo: synthetic@example.test\r\n'));
  const html=Buffer.from(raw.split('\r\n\r\n')[1],'base64').toString();
  assert.match(html,/Saved signoff/);assert.match(html,i?/Receipt issued 2026-12-19/:/Thanks for registering/);
 }
 assert.equal(new Set((await f.rows('draftLog',['Gmail draft ID'])).map(r=>r.fields['Gmail draft ID'])).size,2);
 signature='';assert.match((await run(label)).draftAutomations.senderIssue,/signature/);assert.equal(writes.length,2);
});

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

const ownerActor={role:'owner',email:'owner@example.test'};
const noticeId='1111222233338888';
function transfer({amount=120,memo='Taylor Example 12.23 and 12.24',id=noticeId,reference='CAFAKE01',deposited=true}={}){
 const value='$'+amount.toFixed(2);
 return classifyMessage({id,threadId:id,internalDate:String(now+10000),labelIds:deposited?['incoming','deposited']:['incoming'],
  payload:{mimeType:'text/plain',headers:[
   {name:'From',value:'notify@payments.interac.ca'},{name:'Subject',value:'Interac e-Transfer: Different Sender sent you '+value+'. Claim your deposit!'},
   {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=payments.interac.ca'}],
   body:{data:Buffer.from('Message: '+memo+' Transfer Details Reference Number: '+reference+' Amount: '+value+' (CAD)').toString('base64url')}}},
  {'Payments - Incoming':'incoming','Payments - Incoming/Deposited':'deposited'},ownerActor.email);
}
async function registerCamp(f){
 const event={...form(),child:'Taylor Example'};
 const receive=()=>f.native.mailboxEvent(event,{campPlacementSince:since,confirmedDraftFlow:true,now:new Date(now)});
 assert.equal((await receive()).status,'placed');
 const [b]=await f.rows('bookings',['Player','Family']);
 return {bid:b.id,pid:b.fields.Player[0],fid:b.fields.Family[0],receive};
}
const command=fields=>({id:crypto.randomUUID(),reason:'Fictional owner approval',...fields});
const apply=async(f,input)=>{
 const request=body=>f.native.call('camp-change',{actor:ownerActor,input:body});
 const {preview}=await request(input);
 assert.ok(preview);
 const result=await request({...input,preview});
 assert.ok(result.saved);
 assert.equal((await request({...input,preview})).duplicate,true);
 return result;
};
test('a name-only memo needs one recent verified registration and exact coverage, even with another first-name profile',async t=>{
 for(const variant of ['Pymt for Taylor Example','Taylor Example','Taylor','Taylor Example and another','Taylor Example donation','wrong price','old','duplicate']){
  const f=fixture(t),{fid}=await registerCamp(f);
  await f.native.ledger.save('players',{Player:variant==='duplicate'?'Taylor Example':'Taylor','Player status':'Active','Source player ID':'similar',Family:[fid]},{key:'Source player ID'});
  const e=transfer({memo:['duplicate','wrong price','old'].includes(variant)?'Taylor Example':variant,amount:variant==='wrong price'?125:120});
  if(variant==='old')e.received=new Date(now+9*86400000).toISOString();
  for(let i=0;i<2;i++)await f.connect().mailboxEvent(e,{});
  const count=['Pymt for Taylor Example','Taylor Example'].includes(variant)?1:0;
  assert.equal(f.count('Payments'),count,variant);assert.equal(f.count('Payment Allocations'),count,variant);
 }
});

test('owner history verifies an exact Interac source on demand, without posting or matching by price',async t=>{
 let proof=transfer(),reads=0;
 const f=fixture(t,{readDeposit:async({messageId})=>{reads++;assert.equal(messageId,noticeId);return proof;}});
 const {fid}=await registerCamp(f);
 await f.native.mailboxEvent({...transfer(),verified:false},{});
 const db=f.native.ledger;
 const pay=await db.save('payments',{'Source payment ID':'INTERAC-CAFAKE01','Amount CAD':120,Family:[fid],Direction:'Incoming',Method:'E-transfer',Verification:'Verified'},{key:'Source payment ID'});
 const history=async(query=noticeId)=>f.native.call('ledger-automation-history',{actor:ownerActor,baseId:base,query});
 await history('INTERAC-CAFAKE01');assert.equal(reads,0);
 for(let i=0;i<2;i++){
  const h=await history();assert.equal(h.total,1);assert.match(h.results[0].lines.join(' '),/Matched by verified Interac reference/);
  assert.match(h.results[0].lines.join(' '),/Allocate the remaining/);
 }
 for(const e of [{verified:false},{ref:'CAOTHER2'},{amount:121},{id:originalId}]){
  proof={...transfer(),...e};assert.doesNotMatch(JSON.stringify(await history()),/Matched by verified/);
 }
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),0);
 assert.equal((await f.rows('payments',['Evidence reference'])).find(r=>r.id===pay.id).fields['Evidence reference'],undefined);
});
test('an incoming claim gets a later Deposited label, retries by Gmail ID and provider reference, and waits for the actual date',async t=>{
 const f=fixture(t),{bid}=await registerCamp(f);
 const claim=transfer({deposited:false});assert.equal(claim,null);
 await f.native.mailboxEvent(claim,{});assert.equal(f.count('Payments'),0);
 for(const e of [transfer(),transfer(),transfer({id:'1111222233339999'})])await f.connect().mailboxEvent(e,{});
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),1);
 const [b]=await f.rows('bookings',['Verified applied CAD','Due now CAD']);
 assert.equal(b.id,bid);assert.equal(b.fields['Verified applied CAD'],120);assert.equal(b.fields['Due now CAD'],0);
 const [p]=await f.rows('payments',['Payment date','Evidence reference']);
 assert.equal(p.fields['Payment date'],undefined);assert.match(p.fields['Evidence reference'],/1111222233338888; Interac CAFAKE01/);
 const {receipt}=require('../private-attendance/draft-rules.mjs');
 const data={families:await f.rows('families',['Email'])};
 const candidate=receipt(data,(await f.rows('payments',['Direction','Amount CAD','Verification','Family','Method']))[0],day,{allocatedOnly:true});
 assert.match(candidate.review,/actual payment date/);
});
test('an ambiguous child, conflicting reference or date and a claim-only message never allocate',async t=>{
 for(const variant of ['duplicate','wrong date','wrong amount','claim']){
  const f=fixture(t),{fid}=await registerCamp(f);
  if(variant==='duplicate')await f.native.ledger.save('players',{Player:'Taylor Example','Player status':'Active','Source player ID':'second',Family:[fid]},{key:'Source player ID'});
  const e=transfer(variant==='wrong date'?{memo:'Taylor Example 12.23 and 12.26'}:variant==='wrong amount'?{amount:40}:{});
  if(variant==='claim')e.verified=false;
  for(let n=0;n<2;n++)await f.native.mailboxEvent(e,{});
  assert.equal(f.count('Payment Allocations'),0);assert.equal(f.count('Payments'),0);
  assert.equal((await f.rows('intake',['Kind','Review'])).find(x=>x.fields.Kind==='Payment claim').fields.Review,'Needs clarification');
 }
});
test('one exact camp reference accepts two partial deposits without charging twice, even on restart',async t=>{
 const f=fixture(t);await registerCamp(f);
 for(const [i,amount] of [40,80].entries()){
  const e=transfer({amount,memo:'Camp '+ref,id:'111122223333888'+i,reference:'CAFAKE2'+i});
  await f.native.mailboxEvent(e,{});await f.connect().mailboxEvent(e,{});
  assert.equal((await f.rows('bookings',['Verified applied CAD']))[0].fields['Verified applied CAD'],i?120:40);
 }
 assert.equal(f.count('Payments'),2);assert.equal(f.count('Payment Allocations'),2);
});
test('owner verifies an imported deposit, preserves the sent placeholder for review, and cannot replay a second allocation',async t=>{
 let verified=false;
 const sentId='1234567890abcdef';
 const f=fixture(t,{readDeposit:async()=>({...transfer(),verified,sentId,recipient:'synthetic@example.test'})});
 const {bid}=await registerCamp(f);
 await f.native.mailboxEvent({...transfer(),verified:false},{});
 const input=command({action:'deposit',bookingId:bid,messageId:noticeId,reference:'CAFAKE01',amountCents:12000,depositDate:day,sentId});
 await assert.rejects(apply(f,input),/DEPOSIT_NOT_VERIFIED/);verified=true;
 const result=await apply(f,input);
 assert.ok(result.receiptId);assert.equal(f.count('Payment Allocations'),1);
 await f.native.mailboxEvent(transfer(),{});
 await f.native.ledger.save('registrations',{'Confirmation Gmail ID':'aaaabbbbccccdddd'},{id:(await f.rows('registrations',[]))[0].id});
 f.mail.sent=async id=>id;f.mail.create=async()=>assert.fail('Never recreate a sent email');
 await f.draftJob();await f.draftJob();
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),1);
 const logs=await f.rows('draftLog',['Email key','Sent Gmail ID','Status']);
 const log=logs.find(r=>r.fields['Email key']==='Receipt:'+result.receiptId);
 assert.equal(log.fields.Status,'Review');assert.equal(log.fields['Sent Gmail ID'],sentId);
});
test('a manual owner package can replace dated charges once while preserving status and notes, then reprice with audit history',async t=>{
 const f=fixture(t);
 const ledger=f.native.ledger;
 const p=await ledger.save('players',{Player:'Fictional Pickup','Player status':'Active','Source player ID':'temporary'},{key:'Source player ID'});
 for(const [i,sid] of sessionIds.entries()){
  const source='coach:'+sid+':'+p.id;
  const b=await ledger.save('bookings',{'Source booking ID':source,'Booking reference':source,Player:[p.id],'Booking status':'Accepted',
   'Booking type':'Drop-in','Charge review':'Agreed','Charge CAD':60,'First session':[sid],'Covered dates':dates[i],'Start date':dates[i]},{key:'Source booking ID'});
  await ledger.save('attendance',{'Source coverage key':source,'Coverage state':'Active','Session date':dates[i],Session:[sid],Player:[p.id],
   Booking:[b.id],'Attendance status':i?'Not marked':'Present','Coach notes':'Early pickup'},{key:'Source coverage key'});
 }
 const input=command({action:'package',playerId:p.id,sessions:sessionIds,feeCents:10000});
 for(const role of ['coach','admin'])await assert.rejects(f.native.call('camp-change',{actor:{...ownerActor,role,familyAccess:true},input}),/OWNER_ONLY/);
 const {preview}=await f.native.call('camp-change',{actor:ownerActor,input});
 await assert.rejects(f.native.call('camp-change',{actor:ownerActor,input:{...input,preview,feeCents:1}}),/STALE/);
 const result=await apply(f,input);
 assert.equal(f.count('Attendance'),2);
 const seats=await f.rows('attendance',['Coach notes','Attendance status','Booking']);
 assert.ok(seats.every(x=>x.fields['Coach notes']==='Early pickup'&&x.fields.Booking[0]===result.bookingId));
 assert.deepEqual(seats.map(x=>x.fields['Attendance status']).sort(),['Not marked','Present']);
 await apply(f,command({action:'price',bookingId:result.bookingId,feeCents:9000}));
 const bills=await f.rows('bookings',['Agreed booked CAD','Booking status']);
 assert.equal(bills.filter(x=>x.fields['Booking status']==='Accepted').length,1);
 assert.equal(bills.reduce((v,x)=>v+x.fields['Agreed booked CAD'],0),90);
 assert.equal(f.db.get("SELECT count(*) n FROM ol_event WHERE action='camp-correction'").n,2);
 await f.draftJob();await f.draftJob();
 assert.equal(f.drafts.length,0);
});
test('a second session at capacity blocks the complete manual package and no price is invented when pending',async t=>{
 const f=fixture(t,{second:{'Expected headcount (owner reported)':1}});
 const p=await f.native.ledger.save('players',{Player:'Synthetic Manual','Player status':'Active'},{key:'Player'});
 const input=command({action:'package',playerId:p.id,sessions:sessionIds,feeCents:null});
 await assert.rejects(apply(f,input),/CAMP_FULL/);assert.equal(f.count('Bookings'),0);
 await apply(f,{...input,sessions:sessionIds.slice(0,1)});
 const b=(await f.rows('bookings',['Charge CAD','Charge review']))[0].fields;
 assert.equal(b['Charge CAD'],undefined);assert.equal(b['Charge review'],'Needs pricing confirmation');
});


test('owner can move one verified allocation between covered sibling bookings and correct a price only above the paid amount',async t=>{
 const f=fixture(t),{bid,fid}=await registerCamp(f);
 await f.native.mailboxEvent(transfer(),{});
 const ledger=f.native.ledger;
 for(const sid of sessionIds)await ledger.save('sessions',{Capacity:3},{id:sid});
 const sibling=await ledger.save('players',{Player:'Sibling Example','Player status':'Active',Family:[fid]},{key:'Player'});
 const second=await apply(f,command({action:'package',playerId:sibling.id,sessions:sessionIds,feeCents:13000}));
 const [line]=await f.rows('allocations',['Payment','Booking','Applied CAD']);
 assert.deepEqual(line.fields.Booking,[bid]);
 const move=command({action:'move',bookingId:second.bookingId,allocationId:line.id});
 await apply(f,move);
 await assert.rejects(apply(f,{...move,id:crypto.randomUUID()}),/ALLOCATION_CONFLICT/);
 await assert.rejects(apply(f,command({action:'price',bookingId:second.bookingId,feeCents:11000})),/PRICE_CONFLICT/);
 const balances=await f.rows('bookings',['Verified applied CAD','Due now CAD']);
 assert.equal(balances.find(x=>x.id===bid).fields['Verified applied CAD'],0);
 assert.equal(balances.find(x=>x.id===second.bookingId).fields['Verified applied CAD'],120);
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),1);
 assert.equal((await f.rows('allocations',[]))[0].id,line.id);
 await f.connect().mailboxEvent(transfer(),{});
 assert.deepEqual((await f.rows('allocations',['Booking']))[0].fields.Booking,[second.bookingId]);
});
test('an earlier unresolved notice is safely rechecked on authenticated proof and an owner can confirm its date',async t=>{
 const f=fixture(t,{readDeposit:async()=>transfer()}),{bid}=await registerCamp(f);
 await f.native.mailboxEvent({...transfer(),verified:false},{});
 await f.connect().mailboxEvent(transfer(),{});
 const cmd=command({action:'deposit',bookingId:bid,messageId:noticeId,reference:'CAFAKE01',amountCents:12000,depositDate:day});
 assert.equal(f.count('Payment Allocations'),1);
 await assert.rejects(apply(f,{...cmd,depositDate:'2026-12-17'}),/DATE_CONFLICT/);
 await apply(f,cmd);
 const [p]=await f.rows('payments',['Payment date']);
 assert.equal(p.fields['Payment date'],day);
 assert.equal(f.count('Payment Allocations'),1);assert.equal(f.count('Payments'),1);
});
test('a conflicting camp reference and a family name with an unverified middle name never resolve by amount alone',async t=>{
 for(const event of [transfer({memo:'Taylor Example winter camp SS-CAMP-ANOTHER-ACCOUNT'}),{...transfer(),payer:'Synthetic Other Parent',memo:''}]){
  const f=fixture(t);await registerCamp(f);
  await f.native.mailboxEvent(event,{});await f.native.mailboxEvent(event,{});
  assert.equal(f.count('Payment Allocations'),0);assert.equal(f.count('Payments'),0);
 }
});


test('a missing session retries the original form and reaches one draft after the slot is restored',async t=>{
 const f=fixture(t,{second:{'Source session ID':'missing-slot'}});
 const waiting=await f.receive();
 assert.equal(waiting.status,'review');assert.equal(waiting.retryable,true);
 assert.equal(f.count('Bookings'),0);assert.equal(f.count('Attendance'),0);
 await f.native.ledger.save('sessions',{'Source session ID':keys[1]},{id:sessionIds[1]});
 for(let i=0;i<2;i++){await f.receive(originalId,f.connect());await f.draftJob();}
 await f.assertPlaced();assert.equal(f.drafts.length,1);
});
test('the owner repair re-reads the labelled deposit and original sent receipt on both preview and apply',async t=>{
 const {createCloudMail}=require('../private-attendance/gmail-cloud.mjs');
 const {STAR_SOCCER_OWNER}=require('../private-attendance/deployment-config.mjs');
 let enabled=true,recipient='synthetic@example.test',reads=0,cloud;
 const f=fixture(t,{readDeposit:data=>cloud.readDeposit(data)}),{bid}=await registerCamp(f);
 await f.native.mailboxEvent({...transfer(),verified:false},{});
 const memory=new Map(),storage={get:k=>memory.get(k),put:(k,v)=>memory.set(k,v),delete:k=>memory.delete(k),
  transaction:async fn=>fn(storage),setAlarm:()=>{}};
 const sentId='aaaabbbbcccc1234';
 const fetchFn=async(url,options)=>{
  const {hostname,pathname}=new URL(url);
  if(hostname==='oauth2.googleapis.com')return Response.json({access_token:'fixture',refresh_token:'fixture',scope:'https://www.googleapis.com/auth/gmail.modify'});
  assert.equal(hostname,'gmail.googleapis.com');assert.equal(options.method||'GET','GET');
  if(pathname.endsWith('/profile'))return Response.json({emailAddress:STAR_SOCCER_OWNER,historyId:'1'});
  if(pathname.endsWith('/labels'))return Response.json({labels:[{id:'x',name:'Payments - Incoming/Deposited'}]});
  const fake=(id,labelIds,headers,plain,ms)=>Response.json({id,labelIds,threadId:id,internalDate:String(now+ms),
   payload:{mimeType:'text/plain',headers:Object.entries(headers).map(([name,value])=>({name,value})),body:{data:Buffer.from(plain).toString('base64url')}}});
  if(pathname.endsWith('/messages/'+noticeId)){
   reads++;
   return fake(noticeId,enabled?['x']:[],{From:'notify@payments.interac.ca',Subject:'Interac e-Transfer: Other Sender sent you $120.00. Claim your deposit!',
     'Authentication-Results':'mx.google.com; dmarc=pass header.from=payments.interac.ca'},
    'Message: Taylor Example winter camp Transfer Details Reference Number: CAFAKE01 Amount: $120.00 (CAD)',10000);
  }
  assert.ok(pathname.endsWith('/messages/'+sentId));
  return fake(sentId,['SENT'],{From:'Star Soccer <'+STAR_SOCCER_OWNER+'>',To:recipient,Subject:'Star Soccer payment receipt | Taylor Example'},
    'Star Soccer received CAD $120.00 by Interac e-transfer on *[VERIFY\nDEPOSIT DATE BEFORE SENDING]* for Taylor Example’s winter camp.',20000);
 };
 const env={COOKIE_KEY:'fixture-only',LEDGER_DATA_PROVIDER:'native',AIRTABLE_CONFIG:JSON.stringify({baseId:base}),CAMP_AUTO_PLACE_SINCE:since};
 cloud=createCloudMail(storage,env,{fetchFn,clock:()=>now,nativeLedger:f.native.ledger,nativeEvent:f.native.mailboxEvent});
 const login=await cloud.handle('start',{labelFiling:true});
 await cloud.handle('finish',{state:new URL(login.url).searchParams.get('state'),browser:login.browser,code:'fixture'});
 const input=command({action:'deposit',bookingId:bid,messageId:noticeId,reference:'CAFAKE01',amountCents:12000,depositDate:day,sentId});
 const {preview}=await f.native.call('camp-change',{actor:ownerActor,input});
 const confirm=()=>f.native.call('camp-change',{actor:ownerActor,input:{...input,preview}});
 enabled=false;await assert.rejects(confirm(),/DEPOSIT_NOT_VERIFIED/);
 enabled=true;recipient='someone-else@example.test';await assert.rejects(confirm(),/DEPOSIT_NOT_VERIFIED/);
 assert.equal(f.count('Payments'),0);recipient='synthetic@example.test';
 assert.ok((await confirm()).saved);assert.ok((await confirm()).duplicate);
 assert.equal(reads,4);assert.equal(f.count('Payment Allocations'),1);assert.equal(f.count('Payments'),1);
});


test('the bank date action rechecks the same labelled transfer and only fills an absent date once',async t=>{
 let proof=transfer();
 const f=fixture(t,{readDeposit:async()=>proof});
 await registerCamp(f);await f.native.mailboxEvent(proof,{});
 const request=input=>f.native.call('camp-change',{actor:ownerActor,input});
 const {undated}=await request({action:'options'});
 assert.equal(undated.length,1);
 const cmd=command({action:'date',paymentId:undated[0].id,depositDate:day});
 proof={...proof,verified:false};await assert.rejects(request(cmd),/NOT_VERIFIED/);
 proof=transfer();await apply(f,cmd);
 assert.equal((await request({action:'options'})).undated.length,0);
 await assert.rejects(request({...cmd,id:crypto.randomUUID()}),/DATE_CONFLICT/);
 const [receipt]=await f.rows('payments',['Payment date','Amount CAD']);
 assert.equal(receipt.fields['Payment date'],day);assert.equal(receipt.fields['Amount CAD'],120);
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),1);
});

async function campAccount(f,name,cancelled){
 const l=f.native.ledger;
 const family=await l.save('families',{Family:name+' family'},{key:'Family'});
 const player=await l.save('players',{Family:[family.id],Player:name,'Player status':'Active','Source player ID':name},{key:'Source player ID'});
 const booking=await l.save('bookings',{'Booking reference':name,'Source booking ID':name,Player:[player.id],Family:[family.id],
  ...(cancelled?{'Billing basis':'Pass or package'}:{}),'Booking type':cancelled?'Camp package':'Drop-in','Booking status':cancelled?'Cancelled':'Accepted',
  'Fixed-price package':cancelled,'Charge CAD':cancelled?200:120,'Agreed per-visit CAD':60,'Charge review':'Agreed',
  'Start date':dates[0],'Covered dates':dates.join(', '),'First session':[sessionIds[0]]},{key:'Source booking ID'});
 for(const [i,sid] of sessionIds.entries())await l.save('attendance',{'Source coverage key':name+i,Player:[player.id],Session:[sid],
  Booking:[booking.id],...(cancelled?{'Session preparation status':'Excluded'}:{}),'Coverage state':cancelled?'Void':'Active','Session date':dates[i],
  'Attendance status':cancelled?'Not marked':i?'Absent':'Present'},{key:'Source coverage key'});
 return booking.id;
}
const lateFixture=t=>{
 const f=fixture(t);
 f.native=createNativeWorkerRouting(f.db,()=>dates[1],{baseId:base,clock:()=>Date.parse(dates[1]+'T23:00:00Z')});
 return f;
};
test('one owner-authorized transfer pays two attended visits and survives a fresh ledger read',async t=>{
 const f=lateFixture(t),bookingId=await campAccount(f,'Synthetic One',false),secondId=await campAccount(f,'Synthetic Two',false);
 const input=command({action:'shared',bookingId,secondId,lines:dates[0]+', 2026-12-19, 120, CAMOCK01, aaaa111122223333'});
 await assert.rejects(apply(f,{...input,secondId:bookingId}),/FAMILIES/);
 await assert.rejects(apply(f,{...input,lines:input.lines.replace('120','100')}),/SPLIT_AMOUNT/);
 await assert.rejects(f.native.call('camp-change',{actor:{...ownerActor,role:'coach'},input}),/OWNER_ONLY/);
 await apply(f,input);
 assert.equal(f.count('Payments'),1);assert.equal(f.count('Payment Allocations'),2);
 const worker=createNativeWorkerRouting(f.db,()=>dates[1],{baseId:base});
 const rows=(table,fields)=>worker.call('ledger-rows',{table,fields});
 for(const b of await rows('bookings',['Balance CAD','Verified applied CAD']))assert.deepEqual(b.fields,{'Balance CAD':0,'Verified applied CAD':60});
 for(const a of await rows('families',['Verified family receipts CAD']))assert.equal(a.fields['Verified family receipts CAD'],60);
 const {currentLedgerBooks}=require('../private-attendance/native-ledger-books.mjs');
 const {buildSessionBooks}=require('../private-attendance/session-books.mjs');
 const current=currentLedgerBooks(f.db,snapshot().tables,dates[1],{});
 const report=buildSessionBooks(current.tables,dates[1]);
 assert.equal(report.receipts.length,1);assert.equal(report.receipts[0].amount,120);assert.equal(report.receipts[0].unapplied,0);
 const [shared]=report.receipts;
 assert.equal(shared.sharedCamp,true);
 assert.deepEqual(shared.allocations.filter(a=>a.otherHousehold),[{bookingId:secondId,amount:60,otherHousehold:true}]);
 assert.equal(buildSessionBooks(current.tables,dates[1],{receiptId:shared.id,familyId:shared.familyId,fromBookingId:bookingId}).allocationEligible,false);
 const options=await worker.call('camp-change',{actor:ownerActor,input:{action:'options'}});
 assert.equal(options.allocations.length,0);
 await assert.rejects(apply(f,{...input,id:crypto.randomUUID()}),/CONFLICT/);
 const {fields,ownerWorkflows}=require('../private-attendance/owner-workflows.mjs');
 const data=Object.fromEntries(Object.keys(fields).map(key=>[key,[]]));
 for(const key of ['payments','allocations','bookings','attendance','sessions'])data[key]=await worker.ledger.list(key,fields[key]);
 const summary=ownerWorkflows(data,{now,notices:[],calendar:[],desk:{sessions:[]}});
 assert.ok(summary.lines.some(l=>l.text.includes('$120.00 collected and allocated')));
 assert.ok(summary.lines.some(l=>l.text.includes('$0.00 unallocated')));
 const allocation=(await rows('allocations',[]))[0];
 await f.native.ledger.save('allocations',{'Amount CAD':59},{id:allocation.id});
 for(const a of await rows('allocations',['Applied CAD']))assert.equal(a.fields['Applied CAD'],0);
});
test('restore only paid cancelled seats, reject duplicate evidence and leave remaining dates void',async t=>{
 const f=lateFixture(t),bookingId=await campAccount(f,'Synthetic Three',true);
 const lines=dates[0]+', '+dates[1]+', 60, CAMOCK02, aaaa111122223334';
 const input=command({action:'restore',bookingId,lines});
 await assert.rejects(apply(f,{...input,lines:lines+';'+lines}),/DUPLICATE/);
 await assert.rejects(apply(f,{...input,lines:lines.replace('60','70')}),/RATE/);
 await apply(f,input);
 const rows=(table,fields)=>f.native.call('ledger-rows',{table,fields});
 assert.equal(f.count('Attendance'),2);
 assert.deepEqual((await rows('attendance',['Coverage state'])).map(r=>r.fields['Coverage state']).sort(),['Active','Void']);
 assert.equal((await rows('bookings',['Balance CAD']))[0].fields['Balance CAD'],0);
 assert.equal((await rows('bookings',['Billing basis']))[0].fields['Billing basis'],'Attendance');
 const restarted=createNativeWorkerRouting(f.db,()=>dates[1],{baseId:base});
 const roster=await restarted.call('ledger-roster',{baseId:base});
 assert.deepEqual(sessionIds.map(id=>roster.sessions.find(s=>s.id===id).players.length),[1,0]);
 const [restored]=roster.sessions.find(s=>s.id===sessionIds[0]).players;
 assert.equal(restored.playerId,(await rows('bookings',['Player']))[0].fields.Player[0]);
 assert.equal(restored.actualAttendance,'Present');
 const untouched=(await rows('attendance',['Coverage state','Session preparation status'])).find(a=>a.fields['Coverage state']==='Void');
 assert.equal(untouched.fields['Session preparation status'],'Excluded');
 assert.equal(f.count('Payments'),1);
});
test('independent daily deposits can share a bank date',async t=>{
 const f=lateFixture(t),bookingId=await campAccount(f,'Synthetic Four',true);
 const lines=dates.map((d,i)=>d+', '+dates[1]+', 60, CAMOCK0'+i+', aaaa11112222333'+i).join('\n');
 await apply(f,command({action:'restore',bookingId,lines}));
 assert.equal(f.count('Payments'),2);assert.equal(f.count('Payment Allocations'),2);
});
