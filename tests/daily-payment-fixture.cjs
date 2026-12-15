const assert=require('node:assert/strict');
const rec=n=>'rec'+String(n).padStart(14,'0');
const msg=n=>'1aa0000000000'+String(n).padStart(3,'0');
const day='2026-12-15',clock=()=>Date.parse(day+'T19:00:00Z');
const actor={role:'owner',email:'operator@example.test'};
const sessions='Dated Attendance (internal)';

function snapshot(club){
 const link=(name,to,inverse)=>({id:name,name,type:'multipleRecordLinks',config:{linkedTableId:to,inverseLinkFieldId:inverse}});
 const table=(name,names,links,entries=[])=>({
  name,id:name,primaryFieldId:names[0],expected:entries.length,
  fields:[...names.map(name=>({name,id:name,type:name.endsWith(' CAD')?'currency':'singleLineText'})),...links],
  records:entries.map(([i,fields])=>({id:rec(i),createdTime:day,cellValuesByFieldId:fields}))
 });
 const dates=['2026-12-10','2026-12-11'];
 return {base:club,checked:day,tables:[
  table('Families',['Family','Guardian name'],[link('Players','Players','Family'),link('Bookings','Bookings','Family'),link('Payments','Payments','Family')],
   [[1,{Family:club+' Family','Guardian name':club+' Guardian',Players:[rec(2)],Bookings:[rec(3),rec(4)],Payments:[rec(9)]}]]),
  table('Players',['Player','Player status'],[link('Family','Families','Players'),link('Attendance','Attendance','Player'),link('Bookings','Bookings','Player')],
   [[2,{Player:club+' Player','Player status':'Active',Family:[rec(1)],Bookings:[rec(3),rec(4)],Attendance:[rec(5),rec(6)]}]]),
  table('Bookings',['Booking reference','Booking status','Booking type','Start date','Charge CAD','Charge review','Family reference','Covered dates'],[
   link('Player','Players','Bookings'),link('Family','Families','Bookings'),link('Attendance','Attendance','Booking'),link('First session',sessions,'Bookings'),
   link('Payment Allocations','Payment Allocations','Booking')],dates.map((date,i)=>[3+i,{'Booking reference':club+'-B'+i,'Booking status':'Accepted',
    'Booking type':'Drop-in','Start date':date,'Covered dates':date,'Charge CAD':30,'Charge review':'Agreed',
    Player:[rec(2)],Family:[rec(1)],Attendance:[rec(5+i)],'First session':[rec(7+i)]}])),
  table('Attendance',['Attendance entry','Coverage state','Session date','Attendance status'],[
   link('Player','Players','Attendance'),link('Booking','Bookings','Attendance'),link('Session',sessions,'Attendance')],
   dates.map((date,i)=>[5+i,{'Attendance entry':'Mark '+i,'Coverage state':'Active','Session date':date,'Attendance status':'Present',
    Player:[rec(2)],Booking:[rec(3+i)],Session:[rec(7+i)]}])),
  table(sessions,['Session','Date','Session status','Venue','Time'],[link('Attendance','Attendance','Session'),link('Bookings','Bookings','First session')],
   dates.map((Date,i)=>[7+i,{Session:club+' Session',Date,'Session status':'Completed',Venue:'Field',Time:'3 pm',Attendance:[rec(5+i)],Bookings:[rec(3+i)]}])),
  table('Payments',['Payment reference','Source payment ID','Verification','Direction','Method','Amount CAD','Family reference','Evidence reference','Payment date','Verified by'],[
   link('Family','Families','Payments'),link('Payment Allocations','Payment Allocations','Payment')],
   [[9,{'Payment reference':club+'-PAY','Source payment ID':club+'-TEST','Evidence reference':'Gmail '+msg(1)+'; Fixture payment',
    Verification:'Verified',Direction:'Incoming',Method:'E-transfer','Verified by':'Fixture owner','Payment date':day,'Amount CAD':30,Family:[rec(1)]}]]),
  table('Payment Allocations',['Allocation ID','Amount CAD','Review status'],[link('Payment','Payments','Payment Allocations'),link('Booking','Bookings','Payment Allocations')]),
  table('Email Intake',['Message ID','Gmail thread ID','Kind','Review','Received date','Subject','Candidate amount CAD'],[],
   [1,2].map(i=>[10+i,{'Message ID':msg(i),'Gmail thread ID':msg(3),Kind:'Payment claim',Review:'Needs clarification',
    'Received date':day,Subject:club+' transfer '+i,'Candidate amount CAD':30}])),
  table('Email Draft Log',['Email key','Email kind','Status','Sent Gmail ID','Gmail draft ID','Recipient'],[],
   [[20,{'Email key':'Receipt:'+rec(9),'Email kind':'Receipt',Status:'Sent','Sent Gmail ID':msg(4),'Gmail draft ID':'fixture-draft'}],
    [21,{'Email key':'Confirmation:'+rec(3),'Email kind':'Confirmation',Status:'Sent','Sent Gmail ID':msg(6),Recipient:'family@example.test'}]]),
  table('Website Registrations',['Reference','Child','Requested option','Source Gmail ID','Status','Parent email'],[link('Booking','Bookings','Website Registrations')],
   [[22,{Reference:'Fixture registration',Child:club+' Player','Requested option':'Camp','Source Gmail ID':msg(5),Status:'Expected',
     'Parent email':'family@example.test',Booking:[rec(3)]}]])
 ]};
}

async function fixture(t,club){
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot}=await import('../private-attendance/native-ledger.mjs');
 const {createNativeWorkerRouting}=await import('../private-attendance/native-worker-routing.mjs');
 const {createCloudMail}=await import('../private-attendance/gmail-cloud.mjs');
 const db=openStore();t.after(()=>db.close());
 importSnapshot(db,snapshot(club));
 const worker=createNativeWorkerRouting(db,()=>day,{clock});
 const memory=new Map();
 const storage={
  get:async key=>Array.isArray(key)?new Map(key.filter(k=>memory.has(k)).map(k=>[k,memory.get(k)])):memory.get(key),
  put:async (k,v)=>memory.set(k,v),delete:async key=>(Array.isArray(key)?key:[key]).forEach(k=>memory.delete(k)),
  list:async({prefix})=>new Map([...memory].filter(([k])=>k.startsWith(prefix))),
  transaction:async fn=>fn(storage),setAlarm:async()=>{}
 };
 const ownerAddress='owner@'+club.toLowerCase()+'.test';
 let grants=0;
 const fetchFn=async(input,options)=>{
  const url=new URL(input),key=url.pathname.split('/').at(-1);
  if(url.hostname==='oauth2.googleapis.com'){
   grants++;return Response.json({access_token:'fixture',refresh_token:'synthetic',scope:'https://www.googleapis.com/auth/gmail.readonly'});
  }
  // No provider writes, outgoing mail, draft requests or Airtable access.
  assert.equal(url.hostname,'gmail.googleapis.com');
  assert.equal(options.method||'GET','GET');
  if(key==='profile')return Response.json({emailAddress:ownerAddress,historyId:'1'});
  if(key==='labels')return Response.json({labels:[{id:'test',name:'Payments - Incoming/Deposited'}]});
  if(key==='threads'||key==='messages')return Response.json({});
  if([msg(1),msg(2),msg(5)].includes(key))return Response.json({id:key,labelIds:[]});
  throw Error('Unexpected fixture request');
 };
 const mail=createCloudMail(storage,{COOKIE_KEY:'fixture-secret',FOLLOWUP_24H_ENABLED:'true',AIRTABLE_CONFIG:JSON.stringify({baseId:club,tables:{}})},
  {nativeLedger:worker.ledger,nativeLink:worker.link,clock,fetchFn});
 const login=await mail.handle('start',{ownerAddress});
 await mail.handle('finish',{state:new URL(login.url).searchParams.get('state'),browser:login.browser,code:'fixture'});
 const list=async(kind='other')=>(await mail.handle('attention',{kind})).items;
 const followups=async()=>(await mail.handle('family-followups')).items;
 memory.set('rf:report',{lastScheduledAt:clock(),checkedAt:clock(),state:'ready',eligibleBookings:1,
   items:[{key:'new-player-followup:'+rec(3),label:'Legacy task',bookingUrl:'https://airtable.com/fixture'}]});
 return {list,worker,db,mail,grants:()=>grants,followups};
}
module.exports={actor,clock,day,fixture,msg,rec,snapshot};
