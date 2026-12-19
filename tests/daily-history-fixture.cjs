// Isolated, fictional clubs with identical external IDs and independent ledgers.
const rid=n=>'rec'+String(n).padStart(14,'0');
const booking=rid(2),payment=rid(3),original='ad000000000001',sent='ad000000000002';
const day='2030-07-08';
const table=(name,names,rows=[],links={})=>({name,id:name,primaryFieldId:names[0],expected:rows.length,
 fields:[...names.map(field=>({name:field,id:field,type:field.endsWith(' CAD')?'currency':'singleLineText'})),
  ...Object.entries(links).map(([field,target])=>({name:field,id:field,type:'multipleRecordLinks',config:{linkedTableId:target}}))],
 records:rows.map(([n,fields])=>({id:rid(n),createdTime:'2030-07-08T08:00:00Z',cellValuesByFieldId:fields}))});

async function historyClub(slug,{gmailSync,retryCampPlacement,ledgerReady=()=>'native'}={}){
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot,ledgerQuery}=await import('../private-attendance/native-ledger.mjs');
 const {createNativeWorkerRouting}=await import('../private-attendance/native-worker-routing.mjs');
 const {createCoachHandler}=await import('../private-attendance/coach-http.mjs');
 const {createCoachStore}=await import('../private-attendance/coach-store.mjs');
 const store=openStore(),origin='https://desk.'+slug+'.test',ownerEmail='owner@'+slug+'.test',recipient='guardian@'+slug+'.test';
 let now=Date.parse(day+'T09:01:00.010Z');
 const clock=()=>now,set=time=>{now=Date.parse(day+'T'+time+'Z');};
 const reference=slug+'-Q27';
 importSnapshot(store,{base:slug,checked:day,tables:[
  table('Families',['Family'],[[1,{Family:'Example household'}]]),
  table('Bookings',['Booking reference','Booking status'],[
   [2,{'Booking reference':reference,'Booking status':'Expected',Family:[rid(1)]}],
   [12,{'Booking reference':slug+'-unrelated','Booking status':'Accepted',Family:[rid(1)]}]
  ],{Family:'Families'}),
  table('Website Registrations',['Reference','Received at','Parent email','Source Gmail ID','Confirmation Gmail ID','Status'],[
   [4,{Reference:reference,'Parent email':recipient,'Received at':day+'T08:59:00.000Z','Source Gmail ID':'ad000000000003',Status:'Expected',Booking:[booking]}]
  ],{Booking:'Bookings'}),
  table('Payments',['Payment reference','Verification','Verified by','Amount CAD','Evidence reference','Method','Direction','Payment date'],[
   [3,{'Payment reference':'PAY-'+reference,Verification:'Review','Amount CAD':30,Direction:'Incoming',Method:'E-transfer',
    'Evidence reference':'Gmail '+original+'; Example',Family:[rid(1)],'Payment date':day}],
   [13,{'Payment reference':'older-'+slug,Verification:'Verified','Amount CAD':20,Method:'E-transfer',Direction:'Incoming','Payment date':day}]
  ],{Family:'Families'}),
  table('Payment Allocations',['Review status','Amount CAD','Applied CAD'],[
   [5,{Booking:[booking],Payment:[payment],'Review status':'Verified allocation','Amount CAD':30}]
  ],{Booking:'Bookings',Payment:'Payments'}),
  table('Email Intake',['Message ID','Source','Sender','Subject','Received date','Kind','Review','Gmail thread ID','Original message link','Next action','Candidate amount CAD','Web client reference','Gmail draft ID']),
  table('Email Draft Log',['Email key','Email kind','Status','Gmail draft ID','Gmail thread ID','Sent Gmail ID','Recipient','Source record','Review detail'])
 ]});
 const coaches=createCoachStore({store,ownerEmail,ownerName:'Example owner'});
 const actor=coaches.actor(ownerEmail),coachEmail='assistant@'+slug+'.test';
 coaches.saveUser(actor,{email:coachEmail,role:'coach',name:'Example coach'});
 const coach=coaches.actor(coachEmail);
 const decisions=new Map();
 const routing=createNativeWorkerRouting(store,()=>day,{clock,baseId:slug,readPaymentReviews:()=>decisions});
 const history=(payload)=>routing.call('ledger-automation-history',{actor,baseId:slug,...payload});
 const handler=createCoachHandler({coaches,origin,assets:{},cookieKey:'fixture'.repeat(12),
  overview:async()=>({sessions:[]}),ledgerReady,gmailSync,retryCampPlacement,
  nativeLedger:(actor,input)=>({...ledgerQuery(store,actor,input,day),live:true}),
  automationHistory:(query,actor,record)=>history({query,actor,record}),
  auth:{session:key=>['owner','coach'].includes(key)?{actor:key==='owner'?actor:coach,csrf:'fixture'}:null}});
 const request=(payload,role='owner')=>handler(new Request(origin+'/workspace/api/automation-history',{method:'POST',headers:{
  Origin:origin,'Content-Type':'application/json','X-CSRF-Token':'fixture',Cookie:'__Host-ss_staff='+role
 },body:JSON.stringify(payload)}));
 await routing.mailboxEvent({type:'payment',id:original,received:day+'T09:00:01.123Z',sender:'example@transfer.test',subject:'Transfer '+reference,
  thread:original,verified:false,amount:30},{});
 set('09:02:01.123');
 await routing.ledger.save('bookings',{'Booking status':'Accepted'},{id:booking});
 set('09:04:01.123');
 await routing.ledger.save('payments',{Verification:'Verified','Verified by':'Fixture owner'},{id:payment});
 return {store,origin,actor,coach,clock,set,reference,recipient,routing,handler,request,history,decisions};
}

async function populate(club){
 const {processDraft,observeDraftSend}=await import('../private-attendance/draft-job.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const {set,clock,recipient,actor,routing}=club,db=routing.ledger;
 const seen=new Map(),storage={get:k=>seen.get(k),put:(k,v)=>seen.set(k,v),transaction:f=>f(storage)};
 let created=0;
 const c={to:recipient,kind:'Receipt',key:'Receipt:'+payment,source:payment,html:'Example receipt',subject:'Receipt'};
 const mail={prior:async()=>false,create:async()=>{created++;return {id:'draft-27',message:{threadId:original,internalDate:String(clock()-800)}};},
  sent:async(id,to)=>id===sent&&to===recipient?id:null,getDraft:async()=>null};
 const process={c,db,storage,mail,clock};
 set('09:06:01.923');
 await processDraft({...process,old:{}});
 set('09:11:01');
 await db.save('draftLog',{'Email key':c.key,'Review detail':'Reviewed draft','Gmail thread ID':'ad00000000000a'},{key:'Email key'});
 set('09:17:00');
 const message={id:sent,threadId:'ad00000000000b',labelIds:['SENT'],internalDate:String(clock()-5000),payload:{
  mimeType:'text/html',body:{data:Buffer.from('<p>Email reference: '+marker(c.key)+'</p>').toString('base64url')},
  headers:[{name:'To',value:recipient},{name:'From',value:actor.email},{name:'Subject',value:'Payment received'}]
 }};
 const observe=()=>observeDraftSend({message,db,storage,mail,owner:actor.email});
 const success=await observe();
 return {message,success,observe,created:()=>created};
}
const campTarget={messageId:'ad000000000099',reference:'SS-CAMP-DEADBEEF-ABCD-1234-ABCD-123456789AB'};
const campIntake={'Message ID':campTarget.messageId,'Web client reference':campTarget.reference,Kind:'Registration candidate',
 Source:'Star Soccer Gmail',Sender:'noreply@formspree.io',Subject:'Star Soccer camp registration',
 Review:'Needs clarification','Next action':'Check the dates <img src=x> before placing.'};
module.exports={rid,booking,payment,original,sent,day,historyClub,populate,campTarget,campIntake};
