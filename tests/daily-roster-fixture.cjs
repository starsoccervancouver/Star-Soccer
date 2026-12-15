const assert=require('node:assert/strict');
const {localStorage,secret}=require('./starter-fixture.cjs');

const code=n=>String(n).padStart(14,'0');
const id=n=>'rec'+code(n);
const at='2030-07-01T00:00:00.000Z';
const day='2030-07-06';
const kinds={families:'Families',players:'Players',sessions:'Dated Attendance (internal)',bookings:'Bookings',
 attendance:'Attendance',enrollments:'Recurring Enrollments',registrations:'Website Registrations',
 reminders:'RSVP Reminders',intake:'Email Intake'};
const ids=Object.fromEntries(Object.keys(kinds).map((alias,i)=>[alias,'tbl'+code(i+1)]));
const ref=(name,target,inverse)=>({id:name,name,type:'multipleRecordLinks',config:{linkedTableId:ids[target],inverseLinkFieldId:inverse}});
const table=(alias,names,links,values=[])=>({name:kinds[alias],id:ids[alias],primaryFieldId:names[0],
 fields:[...names.map(name=>({id:name,name,type:'singleLineText'})),...links],
 expected:values.length,records:values.map(([n,fields])=>({id:id(n),createdTime:at,cellValuesByFieldId:fields}))});
function fixture(slug){
 const base='app'+code(slug==='pine'?1:2);
 const address='guardian@'+slug+'.test';
 return {base,checked:at,tables:[
  table('families',['Family','Guardian name','Email','Phone','Roster verified email'],[ref('Players','players','Family'),ref('Email Intake','intake','Family')],
   [[1,{Family:'Household','Guardian name':'Guardian',Players:[id(2)],'Email Intake':[id(9)]}]]),
  table('players',['Player','Player status'],[ref('Family','families','Players')],
   [[2,{Player:slug+' trainee','Player status':'Active',Family:[id(1)]}]]),
  table('intake',['Sender','Message ID'],[ref('Family','families','Email Intake')],
   [[9,{Sender:address,'Message ID':'aabbccddeeff',Family:[id(1)]}]]),
  table('sessions',['Session','Source session ID','Date','Time','Session status','Capacity'],[ref('Attendance','attendance','Session')],
   [3,4].map(n=>[n,{Session:'Saturday private lesson','Source session ID':'private-lesson:'+id(n+2)+':'+day,
    Date:day,Time:n===3?'9 AM–10 AM':'10 AM–11 AM','Session status':'Planned',Capacity:1,Attendance:[id(n+4)]}])),
  table('bookings',['Booking reference','Booking type','Booking status','Start date'],[ref('Player','players'),ref('Family','families')],
   [5,6].map(n=>[n,{'Booking reference':'Test '+n,'Booking type':n===5?'Private inquiry':'','Booking status':'Accepted',
    'Start date':day,Player:[id(2)],Family:[id(1)]}])),
  table('attendance',['Coverage state','Session date','Attendance status'],[ref('Player','players'),ref('Session','sessions','Attendance'),ref('Booking','bookings')],
   [7,8].map(n=>[n,{'Coverage state':'Active','Session date':day,'Attendance status':'Not marked',Player:[id(2)],Session:[id(n-4)],Booking:[id(n-2)]}])),
  table('enrollments',['Enrollment'],[]),table('registrations',['Registration'],[]),table('reminders',['Reminder'],[])
 ]};
}
async function install(t,slug){
 const [{AttendanceCoordinator,default:entry},{createCoachStore},{createCoachAuth},{importSnapshot}]=await Promise.all(
  ['cloudflare/production-worker','coach-store','coach-auth','native-ledger'].map(n=>import('../private-attendance/'+n+'.mjs')));
 const data=fixture(slug),origin='https://desk.'+slug+'.test',ownerEmail='director@'+slug+'.test',ownerName='Director';
 const config={baseId:data.base,tables:ids,exclusiveWriter:true,handoffEvidence:'isolated exercise'};
 const instances=new Map(),calls=[];
 const env={ATTENDANCE_MODE:'live',OWNER_APPROVED:'true',LIVE_EMAIL_SENDS:'false',LIVE_AIRTABLE_WRITES:'false',LEDGER_DATA_PROVIDER:'native',
  ADMIN_KEY:secret(),COOKIE_KEY:secret(),COACH_DASHBOARD_ENABLED:'true',COACH_ORIGIN:origin,COACH_OWNER_EMAIL:ownerEmail,
  COACH_OWNER_NAME:ownerName,AIRTABLE_CONFIG:JSON.stringify(config),
  ATTENDANCE_COORDINATOR:{idFromName:name=>name,get:name=>({fetch:(input,options)=>{
   const request=input instanceof Request?input:new Request(input,options);
   calls.push(new URL(request.url).pathname);
   return instances.get(name).fetch(request);
  }})}};
 const spawn=(name,storage)=>{
  if(!storage){
   storage=localStorage();t.after(()=>storage.close());
   storage.get=async()=>undefined;
  }
  const worker=new AttendanceCoordinator({id:name,storage},env);
  instances.set(name,worker);return worker;
 };
 const main='single-private-writer-v1';
 let workspace=spawn(main);
 const ledger=spawn('private-gmail-ledger-v1');
 importSnapshot(ledger.store,data);
 const coaches=createCoachStore({store:workspace.store,ownerEmail,ownerName});
 const auth=createCoachAuth({store:workspace.store,coaches,origin});
 const owner=auth.createVerifiedSession(ownerEmail),coachEmail='coach@'+slug+'.test';
 coaches.saveUser(coaches.actor(ownerEmail),{email:coachEmail,name:'Coach',role:'coach'});
 coaches.assign(coaches.actor(ownerEmail),{email:coachEmail,sessionId:id(3),assigned:true});
 const coach=auth.createVerifiedSession(coachEmail);
 function api(route,body,user=owner,mode='last-checked'){
  return workspace.fetch(new Request(origin+'/workspace/api/'+route,{method:body?'POST':'GET',headers:{
   Cookie:'__Host-ss_staff='+user.token,origin,'X-CSRF-Token':user.csrf,'Content-Type':'application/json','X-Coach-Roster':mode
  },body:JSON.stringify(body)}));
 }
 async function desk(user=owner,mode){
  const response=await api('desk',undefined,user,mode);
  assert.equal(response.status,200);return response.json();
 }
 const expected={name:'Guardian',email:'',phone:''};
 const edit={familyId:id(1),playerId:id(2),expected,contact:{...expected,email:'guardian@'+slug+'.test'}};
 return {origin,fetch:request=>entry.fetch(request,env),api,desk,edit,coach,owner,ledger,calls,restart(){workspace=spawn(main,workspace.ctx.storage);}};
}
module.exports={install,id};
