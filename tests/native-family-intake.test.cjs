const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

test('Add Parent, contact edits and authenticated registration capture share native family records',async()=>{
 const [{openStore},{importSnapshot},{createNativeFamilyOperations},{nativeFamilyContacts},{createCoachHandler},{createCoachStore,OWNER_EMAIL}]=await Promise.all(
  ['sqlite-store','native-ledger','native-family-workflows','native-family-contact','coach-http','coach-store'].map(n=>import('../private-attendance/'+n+'.mjs')));
 const db=openStore(),day='2026-12-09',origin='https://attendance.starsoccer.ca';
 const sessions='Dated Attendance (internal)',campId='rec11111111111111',weeklyId='rec22222222222222';
 const links=(name,table,inverse)=>({id:name,name,type:'multipleRecordLinks',config:{linkedTableId:table,inverseLinkFieldId:inverse}});
 const table=(name,names,edges,rows=[])=>({name,id:name,primaryFieldId:names[0],expected:rows.length,records:rows,
  fields:[...names.map(name=>({id:name,name,type:'singleLineText'})),...edges]});
 try{
  importSnapshot(db,{base:'fixture',checked:day,tables:[
   table('Families',['Family','Guardian name','Notes','Email','Phone','Contact status'],[
    links('Players','Players','Family'),links('Website Registrations','Website Registrations','Family'),links('Email Intake','Email Intake','Family'),links('Bookings','Bookings','Family')]),
   table('Players',['Player','Player status','Source player ID','Age','Family reference'],[
    links('Family','Families','Players'),links('Website Registrations','Website Registrations','Player'),links('Bookings','Bookings','Player'),links('Attendance','Attendance','Player')]),
   table('Website Registrations',['Reference','Source Gmail ID','Received at','Parent email','Child','Requested option','Registration kind','Status','Age','Next session date','Processing notes','Camp session keys'],[
    links('Family','Families','Website Registrations'),links('Player','Players','Website Registrations'),links('Booking','Bookings','Website Registrations'),links('Attendance','Attendance','Website Registrations')]),
   table('Bookings',['Booking reference','Source booking ID','Booking type','Booking status','Charge review','Charge CAD','Start date','Covered dates','Accepted date','Family reference'],[
    links('Player','Players','Bookings'),links('Family','Families','Bookings'),links('First session',sessions,'Bookings'),links('Attendance','Attendance','Booking'),links('Website Registrations','Website Registrations','Booking')]),
   table('Attendance',['Attendance entry','Source coverage key','Coverage state','Coverage approved','Session date','Attendance status'],[
    links('Player','Players','Attendance'),links('Session',sessions,'Attendance'),links('Booking','Bookings','Attendance'),links('Website Registrations','Website Registrations','Attendance')]),
   table(sessions,['Session','Source session ID','Session status','Date','Venue','Time','Capacity','Session rate CAD'],[
    links('Attendance','Attendance','Session'),links('Bookings','Bookings','First session')],[
    {id:campId,createdTime:day,cellValuesByFieldId:{Session:'Fixture Pro-D','Source session ID':'SS-20261120-KITS-PROD','Session status':'Confirmed',Date:'2026-11-20',Venue:'Kitsilano Turf',Time:'12 pm–3 pm',Capacity:12}},
    {id:weeklyId,createdTime:day,cellValuesByFieldId:{Session:'Fixture drop-in','Session status':'Confirmed',Date:day,'Session rate CAD':25}}
   ]),
   table('Email Intake',['Message ID','Source','Sender','Subject','Received date','Kind','Review','Gmail thread ID','Original message link','Next action',
    'Parent email','Parent name','Player name','Requested training','Web client reference'],[links('Family','Families','Email Intake')])
  ]});
  const coaches=createCoachStore({store:db}),actor=coaches.actor(OWNER_EMAIL);
  const flow=createNativeFamilyOperations(db,()=>day,email=>coaches.actor(email),
   {placementSince:'2026-11-01T00:00:00Z',clock:()=>Date.parse('2026-11-19T18:00:00Z')}),contacts=nativeFamilyContacts(db);
  const app=createCoachHandler({coaches,origin,assets:{},...flow,cookieKey:'fixture'.repeat(12),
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
   const body=['Registration version: '+version,'Client reference: SS-CAMP-'+id,'Player name: '+child,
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
  const placement=message('PLACEMENT','new@example.invalid','pass','Fixture Player','Fixture Parent',true);
  await flow.registration(placement,{},actor.email);
  await flow.registration(placement,{},actor.email);
  assert.equal(count('Bookings'),1);
  assert.equal(count('Attendance'),1);
  const cmd={id:randomUUID(),sessionId:weeklyId,playerId:player.id,mode:'dropin',rateCents:2500};
  const roster=()=>api('session-roster/add',cmd);
  assert.equal((await roster()).added,1);
  assert.equal((await roster()).duplicate,true);
  const {record:destination}=await api('directory/create',{id:randomUUID(),kind:'family',name:'Destination Parent'});
  const move={playerId:player.id,expectedFamilyId:household.id,familyId:destination.id,transferFinances:true};
  assert.deepEqual((await api('families/link-player',move)).transferred,{bookings:2,payments:0});
  assert.deepEqual((await api('families/link-player',move)).transferred,{bookings:2,payments:0});
  assert.deepEqual((await api('family',{familyId:destination.id,view:'profile'})).family.players,['Fixture Player']);
  assert.equal(count('Email Draft Log'),0);
  assert.equal(db.all('PRAGMA foreign_key_check').length,0);
 }finally{db.close();}
});
