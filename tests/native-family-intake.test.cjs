const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

test('Family, placement, roster, attendance and payment operations commit to the same native ledger',async()=>{
 const [{openStore},{importSnapshot,ledgerQuery},{createNativeFamilyOperations,nativeFamilyWorkflows},{nativeFamilyContacts},{createCoachHandler},{createCoachStore,OWNER_EMAIL}]=await Promise.all(
  ['sqlite-store','native-ledger','native-family-workflows','native-family-contact','coach-http','coach-store'].map(n=>import('../private-attendance/'+n+'.mjs')));
 const {classifyMessage}=await import('../private-attendance/gmail-message.mjs');
 const {createSharedNativeLedger}=await import('../private-attendance/shared-native-ledger.mjs');
 const {createNativeWorkerRouting}=await import('../private-attendance/native-worker-routing.mjs');
 const {createRosterReader,readFields}=await import('../private-attendance/airtable-roster.mjs');
 const folder=mkdtempSync(join(tmpdir(),'star-native-shared-')),file=join(folder,'private.sqlite');
 let db=openStore(file);
 const day='2026-12-09',origin='https://attendance.starsoccer.ca';
 const sessions='Dated Attendance (internal)',campId='rec11111111111111',weeklyId='rec22222222222222';
 const links=(name,table,inverse)=>({id:name,name,type:'multipleRecordLinks',config:{linkedTableId:table,inverseLinkFieldId:inverse}});
 const table=(name,names,edges,rows=[])=>({name,id:name,primaryFieldId:names[0],expected:rows.length,records:rows,
  fields:[...names.map(name=>({id:name,name,type:name.endsWith(' CAD')?'currency':'singleLineText'})),...edges]});
 try{
  importSnapshot(db,{base:'fixture',checked:day,tables:[
   table('Families',['Family','Guardian name','Notes','Email','Phone','Contact status'],[
    links('Players','Players','Family'),links('Website Registrations','Website Registrations','Family'),links('Email Intake','Email Intake','Family'),links('Bookings','Bookings','Family'),links('Payments','Payments','Family'),links('Recurring Enrollments','Recurring Enrollments','Family')]),
   table('Players',['Player','Player status','Source player ID','Age','Family reference'],[
    links('Family','Families','Players'),links('Website Registrations','Website Registrations','Player'),links('Bookings','Bookings','Player'),links('Attendance','Attendance','Player'),links('Recurring Enrollments','Recurring Enrollments','Player')]),
   table('Recurring Enrollments',['Enrollment','Preference','Preference updated at'],[links('Player','Players','Recurring Enrollments'),links('Family','Families','Recurring Enrollments')]),
   table('Website Registrations',['Reference','Source Gmail ID','Received at','Parent email','Child','Requested option','Registration kind','Status','Age','Next session date','Processing notes','Camp session keys'],[
    links('Family','Families','Website Registrations'),links('Player','Players','Website Registrations'),links('Booking','Bookings','Website Registrations'),links('Attendance','Attendance','Website Registrations')]),
   table('Bookings',['Booking reference','Source booking ID','Booking type','Booking status','Charge review','Charge CAD','Start date','Covered dates','Accepted date','Family reference','Balance CAD','Due now CAD','Owner approved confirmation'],[
    links('Player','Players','Bookings'),links('Family','Families','Bookings'),links('First session',sessions,'Bookings'),links('Attendance','Attendance','Booking'),links('Website Registrations','Website Registrations','Booking'),
    links('Payment Allocations','Payment Allocations','Booking')]),
   table('Payments',['Payment reference','Source payment ID','Amount CAD','Direction','Method','Verification','Family reference','Payment date','Verified by','Evidence reference','Payment context'],[
    links('Family','Families','Payments'),links('Payment Allocations','Payment Allocations','Payment')]),
   table('Payment Allocations',['Allocation ID','Amount CAD','Review status'],[links('Booking','Bookings','Payment Allocations'),links('Payment','Payments','Payment Allocations')]),
   table('Attendance',['Attendance entry','Source coverage key','Coverage state','Coverage approved','Session date','Attendance status','RSVP status','RSVP updated at','RSVP response notes'],[
    links('Player','Players','Attendance'),links('Session',sessions,'Attendance'),links('Booking','Bookings','Attendance'),links('Website Registrations','Website Registrations','Attendance')]),
   table(sessions,['Session','Source session ID','Session status','Date','Venue','Time','Capacity','Session rate CAD'],[
    links('Attendance','Attendance','Session'),links('Bookings','Bookings','First session')],[
    {id:campId,createdTime:day,cellValuesByFieldId:{Session:'Fixture Pro-D','Source session ID':'SS-20261120-KITS-PROD','Session status':'Confirmed',Date:'2026-11-20',Venue:'Kitsilano Turf',Time:'12 pm–3 pm',Capacity:12}},
    {id:weeklyId,createdTime:day,cellValuesByFieldId:{Session:'Fixture drop-in','Session status':'Confirmed',Date:day,'Session rate CAD':25}}
   ]),
   table('Email Intake',['Message ID','Source','Sender','Subject','Received date','Kind','Review','Gmail thread ID','Original message link','Next action',
    'Parent email','Parent name','Player name','Requested training','Web client reference','Reply workflow','Gmail draft ID','Reply draft link','Parent email notes'],[links('Family','Families','Email Intake')]),
   table('Email Draft Log',['Email key','Email kind','Source record','Status','Review detail','Recipient','Gmail draft ID','Gmail thread ID','Sent Gmail ID'],[]),
   table('Player Coaching Notes',['Player profile','Technical notes','Game intelligence notes','Physical & coordination notes',
    'Confidence & teamwork notes','Next coaching priority','Session-specific observation'],[],[
     {id:'rec33333333333333',createdTime:day,cellValuesByFieldId:{'Player profile':'Fixture player','Technical notes':'Fixture note'}}
    ]),
   table('Email Templates',['Template','Version','HTML'],[],[{id:'template',createdTime:day,cellValuesByFieldId:{
    Template:'Camp Email Master',Version:'REVIEW05 / Pro-D',HTML:'<img src="logo"><p>VANCOUVER · PRO-D CAMPS</p><p>Registration confirmed</p><h1>{{CAMP_TITLE}}</h1><img src="field"><p>Thanks for registering! {{PLAYER_NAMES}}</p><p>The fee is {{PRICE_PER_PLAYER}}</p><p>Thanks,<br>Romeo</p><img src="signature">'
   }}])
  ]});
  const coaches=createCoachStore({store:db}),actor=coaches.actor(OWNER_EMAIL);
  const placementOptions={placementSince:'2026-11-01T00:00:00Z',clock:()=>Date.parse('2026-11-19T18:00:00Z'),
   preferenceFields:{player:'Player',family:'Family',preference:'Preference',updatedAt:'Preference updated at'}};
  const flow=createNativeFamilyOperations(db,()=>day,email=>coaches.actor(email),placementOptions),contacts=nativeFamilyContacts(db);
  const native=createNativeWorkerRouting(db,()=>day,placementOptions);
  const [oldNote]=await native.call('ledger-coaching-notes',{});
  assert.equal(oldNote.fields['Technical notes'],'Fixture note');
  const reader=createRosterReader({baseId:'app12345678901234',tableMap:Object.fromEntries(Object.keys(readFields).map((name,i)=>[name,'tbl'+String(i).padStart(14,'0')])),
   nativeRead:(table,fields,ids,filter)=>native.call('ledger-rows',{table,fields,ids,filter}),fetchFn:()=>assert.fail('Unexpected Airtable request')});
  const nativeFamily=operation=>(email,input)=>native.call(operation,{actor:coaches.actor(email),input});
  const app=createCoachHandler({coaches,origin,assets:{},...flow,directoryCreate:nativeFamily('directory-create'),
   familyLedger:reader.familyLedger,familyParentName:nativeFamily('family-parent-name'),familyContact:nativeFamily('family-contact'),
   familyPlayerLink:nativeFamily('family-player-link'),sessionRoster:(op,{actor,input})=>native.call(op,{actor:coaches.actor(actor),input}),
   cookieKey:'fixture'.repeat(12),
   overview:()=>assert.fail('Unexpected upstream read'),auth:{session:key=>key==='owner'?{actor,csrf:'ok'}:null}});
  const api=async(path,body)=>{
   const r=await app(new Request(origin+'/workspace/api/'+path,{method:'POST',body:JSON.stringify(body),
    headers:{Origin:origin,'Content-Type':'application/json',Cookie:'__Host-ss_staff=owner','X-CSRF-Token':'ok'}}));
   assert.equal(r.status,200);return r.json();
  };
  const {record:player}=await api('directory/create',{id:randomUUID(),kind:'player',name:'Fixture Player'});
  const input={playerId:player.id,guardianName:'Fixture Parent',email:'old@example.invalid'};
  const {family:household}=await api('family-parent-name',input);
  assert.equal((await api('family-parent-name',input)).family.id,household.id);
  const expected=contacts.read(actor,household.id);
  await api('family-contact',{familyId:household.id,playerId:player.id,expected,contact:{...expected,email:'new@example.invalid'}});
  const message=(id,email,dmarc='pass',child='Fixture Player',guardian='Fixture Parent',place=false)=>{
   const version=place?'SS-DAY-CAMP-V1':'SS-CAMP-V2';
   const body=['Registration version: '+version,'Client reference: SS-CAMP-'+id.toUpperCase(),'Player name: '+child,
    'Parent name: '+guardian,'email: '+email,'Booking type: Camp',
    ...(place?['Camp ID: pro-d-2026-11-20','Session date: 2026-11-20','Player age: 10']:[])].join('\n');
   return {id,threadId:id,internalDate:String(Date.parse(day)),labelIds:['INBOX'],
    payload:{mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')},headers:[
     {name:'From',value:'noreply@formspree.io'},{name:'Subject',value:'Star Soccer camp registration'},
     {name:'Authentication-Results',value:'mx.google.com; dmarc='+dmarc+' header.from=formspree.io'}]}};
  };
  const count=kind=>db.get('SELECT count(*) AS n FROM ol_record WHERE kind=?',kind).n;
  await assert.rejects(()=>flow.registration(message('FAKE','new@example.invalid','fail'),{},actor.email),/UNVERIFIED_REGISTRATION/);
  assert.equal(count('Email Intake'),0);
  const verified=message('VERIFIED','new@example.invalid');
  await flow.registration(verified,{},actor.email);
  await flow.registration(verified,{},actor.email);
  assert.equal(count('Website Registrations'),1);
  assert.equal(count('Email Intake'),1);
  const {family:detail}=await api('family',{familyId:household.id,view:'profile'});
  assert.equal(detail.email,'new@example.invalid');
  const history=await native.call('ledger-automation-history',{actor,query:'new@example.invalid'});
  assert(history.results.some(item=>item.lines.some(line=>line.startsWith('Ledger registration'))));
  assert.deepEqual(detail.players,['Fixture Player']);
  await flow.registration(message('STALE','old@example.invalid'),{},actor.email);
  assert.equal(count('Email Intake'),2);
  assert.equal(count('Website Registrations'),1);
  assert.equal(count('Families'),1);
  assert.equal(count('Players'),1);
  await flow.registration(message('FIRST','first@example.invalid','pass','New Child','New Guardian'),{},actor.email);
  assert.equal(count('Website Registrations'),2);
  assert.equal(count('Families'),2);
  assert.equal(count('Players'),2);
  assert.equal(count('Bookings'),0);
  assert.equal(count('Email Draft Log'),0);
  const originalRun=db.run;
  db.run=(sql,...args)=>{
   if(sql.startsWith('INSERT INTO ol_event')&&args[2]==='directory-record-updated')throw Error('Fixture interruption');
   return originalRun(sql,...args);
  };
  const interrupted=message('INTERRUPTED','interrupt@example.invalid','pass','Interrupted Child','Interrupted Guardian');
  await assert.rejects(()=>flow.registration(interrupted,{},actor.email),/Fixture interruption/);
  db.run=originalRun;
  assert.equal(count('Families'),2);
  assert.equal(count('Players'),2);
  assert.equal(count('Website Registrations'),2);
  await flow.registration(interrupted,{},actor.email);
  assert.equal(count('Families'),3);
  assert.equal(count('Website Registrations'),3);
  const placement=message('a123456789abcd','new@example.invalid','pass','Fixture Player','Fixture Parent',true);
  placement.internalDate=String(Date.parse('2026-11-19T17:00:00Z'));
  const drafts=new Map(),owner='romeo@starsoccer.ca',inquiryId='a123456789abc0',original='<first-fixture@example.invalid>';
  const inquiry={id:inquiryId,threadId:inquiryId,internalDate:placement.internalDate,labelIds:['INBOX'],payload:{
   mimeType:'text/plain',body:{data:Buffer.from('My child is interested in Friday soccer training.').toString('base64url')},
   headers:[{name:'From',value:'new@example.invalid'},{name:'To',value:owner},{name:'Subject',value:'Friday soccer inquiry'},{name:'Message-ID',value:original}]
  }};
  let mailClock=placementOptions.clock();
  const mail={
   registrationSource:async id=>id===placement.id?classifyMessage(placement,{},actor.email):null,
   prior:async()=>false,findSent:async()=>null,getDraft:async id=>drafts.get(id),
   async obsolete(id){assert.ok(drafts.has(id));return 'obsolete';},
   async create(candidate){
    assert.equal(candidate.to,'new@example.invalid');
    const confirmation=candidate.kind==='Confirmation';
    if(confirmation)assert.equal(drafts.size,0);
    else{assert.equal(candidate.kind,'Receipt');assert.match(candidate.allocationHtml,/25\.00/);}
    const draft={id:confirmation?'r-1000000':'r-3000000',message:{threadId:confirmation?'a123456789abc1':'a123456789abc3'}};
    assert.ok(!drafts.has(draft.id));drafts.set(draft.id,draft);return draft;
   }
  };
  const shared=()=>createSharedNativeLedger({db,today:()=>day,actorFor:email=>coaches.actor(email),...placementOptions,clock:()=>mailClock,mailbox:{
   drafts:mail,connected:async()=>true,parentNotes:{
   source:async id=>id===inquiryId?{id,thread:id,kind:'parent',contact:'new@example.invalid',received:new Date(Number(inquiry.internalDate)).toISOString(),
    text:'My child is interested in Friday soccer training.'}:null
  },inquiries:{
   labels:{},owner,
   async read(path){
    if(path==='messages/'+inquiryId)return inquiry;
    if(path==='threads/'+inquiryId)return {id:inquiryId,messages:[inquiry]};
    if(path==='messages')return {messages:[]};
    assert.fail('Unexpected mailbox read '+path);
   },
   async create(input){
    assert.equal(input.threadId,inquiryId);
    assert.match(Buffer.from(input.raw,'base64url').toString(),/In-Reply-To: <first-fixture@example.invalid>/);
    const draft={id:'r-2000000',message:{id:'a123456789abc2',threadId:inquiryId}};
    assert.equal(drafts.size,1);drafts.set(draft.id,draft);return draft;
   }
  }}});
  const runtime=shared(),earlier=Date.parse('2026-11-19T16:00:00Z');
  await runtime.queue.put('filing:enabled',true);
  await runtime.queue.put('mail-drafts:baseline:v1',{at:new Date(earlier).toISOString(),bookings:[],payments:[]});
  const fromScanner=()=>native.mailboxEvent(classifyMessage(placement,{},actor.email),{
   campPlacementSince:placementOptions.placementSince,confirmedDraftFlow:true,now:new Date(placementOptions.clock())});
  await fromScanner();
  await fromScanner();
  assert.equal(count('Bookings'),1);
  assert.equal(count('Attendance'),1);
  const cmd={id:randomUUID(),sessionId:weeklyId,playerId:player.id,mode:'dropin',rateCents:2500};
  const roster=()=>api('session-roster/add',cmd);
  assert.equal((await roster()).added,1);
  assert.equal((await roster()).duplicate,true);
  const ledger=nativeFamilyWorkflows(db,()=>day);
  assert.ok((await reader.familyLedger.directory({includePlayerLinks:false})).some(row=>row.id===household.id));
  const studio=async(authorize,input={operation:'lookup',messageId:placement.id},service=runtime)=>service.studio(new Request(origin+'/workspace/api/studio-ledger',{
   method:'POST',body:JSON.stringify(input),
   headers:{'Content-Type':'application/json',...(authorize&&{Authorization:'Bearer '+'a'.repeat(30)})}
  }),{STUDIO_LEDGER_AUDIENCE:'fixture',STUDIO_LEDGER_SUBJECT:'fixture-owner',STUDIO_LEDGER_NOTES:'true',LIVE_EMAIL_SENDS:'false'},
   async()=>({payload:{aud:'fixture',sub:'fixture-owner',email_verified:true,email:owner}}));
  assert.equal((await studio(false)).status,401);
  assert.equal((await (await studio(true)).json()).status,'pending');
  const placed=db.get("SELECT id FROM ol_record WHERE kind='Bookings' AND label=?",'SS-CAMP-'+placement.id.toUpperCase());
  assert.ok(placed);
  db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',randomUUID(),owner,'directory-record-updated',new Date(earlier).toISOString(),placed.id,
   JSON.stringify({fields:{'Owner approved confirmation':true}}));
  assert.equal((await (await studio(true,{operation:'draft-queue'})).json()).status,'queued');
  await runtime.drafts({queuedOnly:true});
  const reopened=shared();
  assert.equal((await (await studio(true,{operation:'draft-status'},reopened)).json()).status,'checked');
  assert.equal(drafts.size,1);
  await reopened.drafts();
  assert.equal(drafts.size,1);
  await runtime.records.save('intake',{'Message ID':inquiryId,'Gmail thread ID':inquiryId,'Parent email':'new@example.invalid',
   Source:'Star Soccer Gmail',Kind:'Question',Review:'New'},{key:'Message ID'});
  const note={operation:'save-note',messageId:inquiryId,details:{notes:'Friday soccer training'}};
  assert.equal((await (await studio(true,note)).json()).status,'saved');
  assert.equal((await (await studio(true,note)).json()).status,'unchanged');
  const reply={operation:'reply-draft',messageId:inquiryId,replyBody:'Thanks for getting in touch.'};
  assert.equal((await (await studio(true,reply)).json()).status,'drafted');
  assert.equal((await (await studio(true,reply,reopened)).json()).status,'existing');
  assert.equal(drafts.size,2);
  const seat=db.get("SELECT a.source_id FROM ol_record a JOIN ol_link l ON l.origin=a.id AND l.field='Session' JOIN ol_record s ON s.id=l.target WHERE a.kind='Attendance' AND s.source_id=?",weeklyId).source_id;
  const booking=db.get("SELECT b.id,b.source_id FROM ol_record b WHERE b.kind='Bookings' AND b.day=?",day);
  const mark={commandId:randomUUID(),attendanceId:seat,sessionId:weeklyId,playerId:player.id,status:'Present',expectedStatus:'Not marked'};
  await native.ledger.save('attendance',{'RSVP response notes':'Existing note'},{id:seat});
  const event={eventId:'rsvp-1',attendanceId:seat,sessionId:weeklyId,playerId:player.id,
   response:'yes',version:1,timestamp:day+'T10:00:00Z',source:'custom-email-rsvp'};
  assert.equal((await native.call('rsvp-project',{event})).recovered,false);
  assert.equal((await native.call('rsvp-project',{event})).recovered,true);
  await native.call('rsvp-project',{event:{...event,eventId:'rsvp-2',version:2,response:'no'}});
  assert.equal((await native.call('rsvp-project',{event})).status,'superseded');
  const [rsvp]=await native.call('ledger-rows',{table:'attendance',fields:['RSVP status','RSVP response notes','Attendance status'],ids:[seat]});
  assert.equal(rsvp.fields['RSVP status'],'No');
  assert.equal(rsvp.fields['Attendance status'],'Not marked');
  assert.match(rsvp.fields['RSVP response notes'],/^Existing note/);
  const enrollment=await native.ledger.save('enrollments',{Enrollment:'Fixture enrollment',Player:[player.id],Family:[household.id]},{key:'Enrollment'});
  const targets=[{playerId:player.id,familyId:household.id,enrollmentId:enrollment.id}];
  const optOut={player_id:player.id,family_id:household.id,occurred_at:event.timestamp};
  assert.deepEqual(await native.call('rsvp-opt-out',{event:optOut,targets}),{delivered:true});
  assert.deepEqual(await native.call('rsvp-opt-out',{event:optOut,targets}),{delivered:true});
  const [preference]=await native.call('ledger-rows',{table:'enrollments',fields:['Preference'],ids:[enrollment.id]});
  assert.equal(preference.fields.Preference,'Opted out');
  assert.equal((await native.call('attendance-save',{actor,input:mark})).status,'Present');
  assert.equal((await native.call('attendance-save',{actor,input:mark})).duplicate,true);
  const balance=field=>ledgerQuery(db,actor,{view:'record',id:booking.id},day).money.find(item=>item.field===field).cents;
  assert.equal(balance('Due now CAD'),2500);
  const payment={id:randomUUID(),familyId:household.id,date:day,method:'E-transfer',reference:'FIXTURE2500',
   items:[{bookingId:booking.source_id,dueCents:2500,applyCents:2500}]};
  assert.equal((await native.call('record-booking-payment',{actor,input:payment})).saved,true);
  assert.equal((await native.call('record-booking-payment',{actor,input:payment})).alreadySaved,true);
  assert.equal(count('Payments'),1);
  assert.equal(balance('Due now CAD'),0);
  mailClock=Date.parse(day+'T20:00:00Z');
  assert.equal((await (await studio(true,{operation:'draft-queue'},reopened)).json()).status,'queued');
  await reopened.drafts({queuedOnly:true});
  assert.ok(drafts.has('r-3000000'));
  assert.equal(drafts.size,3);
  await ledger.attendance(actor,{...mark,commandId:randomUUID(),status:'Absent',expectedStatus:'Present'});
  assert.equal(balance('Balance CAD'),-2500);
  await ledger.attendance(actor,{...mark,commandId:randomUUID(),expectedStatus:'Absent'});
  const {record:destination}=await api('directory/create',{id:randomUUID(),kind:'family',name:'Destination Parent'});
  const move={playerId:player.id,expectedFamilyId:household.id,familyId:destination.id,transferFinances:true};
  assert.deepEqual((await api('families/link-player',move)).transferred,{bookings:2,payments:1});
  assert.deepEqual((await api('families/link-player',move)).transferred,{bookings:2,payments:1});
  assert.deepEqual((await api('family',{familyId:destination.id,view:'profile'})).family.players,['Fixture Player']);
  const [movedEnrollment]=await native.call('ledger-rows',{table:'enrollments',fields:['Family','Preference'],ids:[enrollment.id]});
  assert.deepEqual(movedEnrollment.fields,{Family:[destination.id],Preference:'Opted out'});
  assert.equal(count('Email Draft Log'),3);
  assert.equal(db.all('PRAGMA foreign_key_check').length,0);
  db.close();db=openStore(file);
  const afterRestart=shared();
  assert.equal((await (await studio(true,{operation:'draft-status'},afterRestart)).json()).status,'checked');
  assert.equal((await (await studio(true,reply,afterRestart)).json()).status,'existing');
  assert.equal(drafts.size,3);
  assert.equal(db.get('PRAGMA integrity_check').integrity_check,'ok');
 }finally{db.close();rmSync(folder,{recursive:true,force:true});}
});
