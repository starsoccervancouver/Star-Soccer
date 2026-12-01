const test=require('node:test');
const assert=require('node:assert/strict');
const inbox='romeo@example.test', now=Date.parse('2026-11-20T08:05Z');
const id=n=>String(1000000000000000+n);
const wrap=fields=>({fields,id:id(100)});
function fixture({tables={},messages=[],threads={},labels={Deposited:'label1'},allowStudioInquiryNotes=false}={}){
 const ledger={list:async name=>(tables[name]||[]).map(wrap)};
 async function read(path,params=[]){
  const headers=params.filter(([name])=>name==='metadataHeaders').map(([,value])=>value.toLowerCase());
  const project=m=>!m||!headers.length?m:{...m,payload:{...m.payload,headers:m.payload.headers.filter(h=>headers.includes(h.name.toLowerCase()))}};
  if(path==='messages')return {messages:messages.map(({id})=>({id}))};
  if(path==='threads')return {threads:Object.keys(threads).map(id=>({id}))};
  if(path.startsWith('messages/')){
   const msg=messages.find(m=>m.id===path.slice(9))||Object.values(threads).flat().find(m=>m.id===path.slice(9));
   if(!msg)throw Error('GMAIL_404');
   return project(msg);
  }
  const key=path.slice(8);if(threads[key])return {messages:threads[key].map(project)};
  throw Error('GMAIL_404');
 }
 return {ledger,read,labels,mailbox:inbox,now,allowStudioInquiryNotes};
}
const query=async(kind,data,cursor)=>{
 const {attentionPage}=await import('../private-attendance/attention-inbox.mjs');
 return attentionPage(fixture(data),kind,cursor);
};
test('saved report metadata reads are bounded, deduplicated and return rows in input order',async()=>{
 const {filterReportItems}=await import('../private-attendance/attention-inbox.mjs');
 const items=Array.from({length:12},(_,n)=>({key:'saved-'+n,messageId:id(n),title:'Weekly training'}));
 items.push({...items[1],key:'another-row'});
 const calls=[];let active=0,peak=0;
 async function read(path){
  const source=path.split('/').pop();calls.push(source);active++;peak=Math.max(active,peak);
  await new Promise(resolve=>setImmediate(resolve));active--;
  if(source===id(3))throw Error('GMAIL_404');
  return {id:source,labelIds:source===id(4)?['admin']:[]};
 }
 const page=await filterReportItems({items,next:'next-page'},'inquiries',{read,labels:{Admin:'admin'}});
 assert.equal(calls.length,12);assert.equal(peak,3);
 assert.deepEqual(page.items,items.filter(item=>item.messageId!==id(4)));assert.equal(page.next,'next-page');
});
const message=(n,labels,subject)=>({id:id(n),threadId:id(n),labelIds:labels,internalDate:String(now+n),payload:{headers:[{name:'Subject',value:subject}]}});
const filingLabels={Admin:'folder-1','Admin/Payroll':'folder-2',Business:'folder-3','Payments - Outgoing':'folder-4','Payments - Incoming':'folder-5',Deposited:'folder-6'};
function incoming(n,subject,from,labels=['INBOX','STARRED']) {
 const row=message(n,labels,subject);
 row.payload.headers.push({name:'From',value:from});
 return row;
}
test('registration queue retains expected and pending requests while suppressing confirmed, declined, past and duplicate sources',async()=>{
 const source=n=>({'Source Gmail ID':id(n),Reference:'Booked '+n});
 const res=await query('registrations',{tables:{registrations:[{...source(1),Status:'Expected'},{...source(2),'Confirmation Gmail ID':id(99)},{...source(3),Status:'Declined'},{...source(4),'Next session date':'2026-11-19'}],intake:[1,5].map(n=>({'Message ID':id(n),Subject:'Request '+n,Kind:'Registration candidate',Review:'Needs clarification'}))}});
 assert.deepEqual(res.items.map(i=>i.title),['Booked 1','Request 5']);
 assert(res.items[0].href.endsWith('#all/'+id(1)));
});
test('actual replies close an inquiry, drafts leave it open and a later incoming message reopens it',async()=>{
 const intake=[1,2,3].map(n=>({Kind:'Question','Message ID':id(n),'Gmail thread ID':id(n),'Reply workflow':n===3?'Sent - confirmed':''}));
 const {items}=await query('inquiries',{tables:{intake},threads:{
  [id(1)]:[message(1,['INBOX'],'One'),message(8,['SENT'],'Reply')],
  [id(2)]:[message(2,[],'Two'),message(9,['DRAFT'],'Draft')],
  [id(3)]:[message(3,['INBOX'],'Three'),message(10,['SENT'],'Reply'),message(11,['INBOX'],'New question')]}});
 assert.deepEqual(items.map(i=>i.title),['Two','New question']);
 assert(items[1].href.endsWith(id(11)));
});
test('Studio notes are projected only for exact current messages in authorized inquiry reports', async()=>{
 const action='Review the parent inquiry.\n\nStudio inquiry note (review): Requests after-school training.';
 const inquiry=n=>({Kind:'Question','Message ID':id(n),'Gmail thread ID':id(n),'Next action':action});
 const fixtures={tables:{intake:[inquiry(1),inquiry(2),inquiry(3),{...inquiry(6),'Next action':'Studio inquiry note (review): Asks about the venue.'}]},threads:{
  [id(1)]:[message(1,['INBOX'],'Current question')],
  [id(2)]:[message(2,['INBOX'],'Previous question'),message(4,['INBOX'],'Updated question')],
  [id(3)]:[message(3,['INBOX'],'Answered question'),message(5,['SENT'],'Answer')],
  [id(6)]:[message(6,['INBOX'],'New question')]
 }};
 const authorized=await query('inquiries',{...fixtures,allowStudioInquiryNotes:true});
 assert.deepEqual(authorized.items.map(item=>[item.messageId,item.inquiryNote]),[
  [id(1),'Requests after-school training.'],[id(4),undefined],[id(6),'Asks about the venue.']
 ]);
 const unauthorized=await query('inquiries',fixtures);
 assert.equal(unauthorized.items.some(item=>'inquiryNote' in item),false);
});
test('incoming transfers remain pending when read, reminders reconcile by exact reference and verified evidence resolves a transfer',async()=>{
 function transfer(n,ref,labels,subject='Interac e-Transfer: A sent you $50.00.',valid=true){
  const m=message(n,labels,subject);
  m.payload.mimeType='text/plain';
  m.payload.body={data:Buffer.from('Reference Number: '+ref).toString('base64url')};
  m.payload.headers.push({name:'From',value:'notify@payments.interac.ca'},{name:'authentication-results',value:'mx.google.com; dmarc='+(valid?'pass':'fail')+' header.from=payments.interac.ca'});
  return m;
 }
 const nested=await query('payments',{labels:{...filingLabels,'Payments - Incoming/Deposited':'nested'},messages:[transfer(2,'DEF456',['nested']),transfer(4,'HIJ789',[filingLabels['Payments - Incoming']],'Interac e-Transfer: Jamie Parent sent you $50.00.')]});
 assert.deepEqual(nested.resolved,['INTERAC-DEF456']);assert.deepEqual(nested.items.map(i=>i.key),['INTERAC-HIJ789']);
 const res=await query('payments',{messages:[transfer(1,'ABC123',[]),transfer(2,'DEF456',[]),transfer(3,'DEF456',['label1']),transfer(4,'HIJ789',[]),transfer(5,'SPOOF1',[],undefined,false)],tables:{payments:[{Verification:'Verified',Direction:'Incoming','Evidence reference':'Gmail '+id(4)+'; Interac HIJ789'}]}});
 assert.deepEqual(res.items.filter(i=>!res.resolved.includes(i.key)).map(i=>i.key),['INTERAC-ABC123']);
 assert.deepEqual(new Set(res.resolved),new Set(['INTERAC-DEF456','INTERAC-HIJ789']));
});
test('other mail skips tracked and answered threads and opens the exact flagged incoming message',async()=>{
 const threads={[id(1)]:[message(1,['INBOX','IMPORTANT'],'Tracked')],[id(2)]:[incoming(2,'Winter soccer camp availability','Parent <parent@example.test>')],[id(3)]:[message(3,['INBOX','IMPORTANT'],'Old'),message(4,['SENT'],'Answered')]};
 const {items}=await query('other',{tables:{intake:[{Kind:'Question','Gmail thread ID':id(1)}]},threads});
 assert.deepEqual(items.map(i=>i.key),[id(2)]);
});

test('staff filing excludes administrative threads from parent inquiries, manual followups and flagged mail',async()=>{
 const threads={},intake=[];
 for(const [i,label] of ['Admin','Admin/Payroll','Business','Payments - Outgoing'].entries()){
  const n=i+1;
  threads[id(n)]=[incoming(n,'Friday soccer camp question','camp@example.test',['STARRED','IMPORTANT','INBOX',filingLabels[label]])];
 }
 for(const n of [1,2])intake.push({'Message ID':id(n),'Gmail thread ID':id(n),Kind:'Question',Subject:'Friday soccer camp question'});
 intake.push({'Message ID':id(3),'Gmail thread ID':id(3),Kind:'Other',Subject:'Friday soccer camp question',Review:'Needs clarification'});
 const parent=incoming(5,"Can you confirm my child's winter camp invoice?",'Parent <family@example.test>',['INBOX','IMPORTANT']);
 threads[parent.id]=[parent];
 intake.push({'Message ID':parent.id,'Gmail thread ID':parent.id,Kind:'Question',Subject:parent.payload.headers[0].value});
 const camp=incoming(6,'Winter camp pickup on Friday','guardian@example.test');
 threads[camp.id]=[camp];
 intake.push({'Message ID':camp.id,'Gmail thread ID':camp.id,Kind:'Other',Subject:camp.payload.headers[0].value,Review:'Needs clarification'});
 const fixture={tables:{intake},threads,labels:filingLabels};
 const inquiries=await query('inquiries',fixture),other=await query('other',fixture);
 assert.deepEqual(inquiries.items.map(item=>item.key),[parent.id]);
 assert.deepEqual([...new Set(other.items.map(item=>item.key))],[camp.id]);
});

test('flagged payroll, vendor and service mail stays outside the coaching inbox',async()=>{
 const rows=[
  incoming(1,'Payroll summary for Star Soccer','Payroll <payroll@example.test>'),
  incoming(2,'Vendor invoice for soccer equipment','Accounts Receivable <billing@equipment.example.test>'),
  incoming(3,'Your ChatGPT invoice for expensing','OpenAI <noreply@tm.openai.com>'),
  incoming(4,'Security alert for your Google Account','Google <no-reply@accounts.google.com>'),
  incoming(5,'Your Stripe payout is on its way','Stripe <notifications@stripe.com>'),
  incoming(6,'Weekly digest','editor@example.test',['INBOX','IMPORTANT']),
  incoming(7,'Soccer camp registration for my child','Guardian <guardian@example.test>')
 ];
 const threads=Object.fromEntries(rows.map(row=>[row.id,[row]]));
 const {items}=await query('other',{threads,labels:filingLabels});
 assert.deepEqual(items.map(item=>item.key),[id(7)]);
});

const officeAlerts=[
 incoming(20,'[Case #12345] Reduce Business Plus trial from two licences to one before Nov 28; automatic licence controls unavailable','Google Workspace Support <workspacesupport@google.com>'),
 incoming(21,'[club/Star-Soccer] Run failed: Deploy static content to Pages','GitHub <notifications@github.com>'),
 incoming(22,'Windsor.ai: Airtable authentication failed','Windsor.ai <hi@mailing.windsor.ai>'),
];
const parentQuestions=[
 incoming(25,'Re: Soccer camp','Parent <member@example.test>'),
 incoming(26,'Can I get an invoice for the winter camp?','Parent <member@example.test>'),
 incoming(27,'Security question about soccer camp pickup','Parent <member@example.test>'),
];
test('unlabelled office notices stay out of inquiries, manual follow-ups and flagged Gmail results',async()=>{
 const accountAlert=incoming(23,'Security alert','Google <no-reply@accounts.google.com>');
 const rows=[...officeAlerts,accountAlert,...parentQuestions],threads=Object.fromEntries(rows.map(m=>[m.id,[m]]));
 for(const [kind,intakeKind] of [['inquiries','Question'],['other','Other'],['other',null]]){
  const intake=intakeKind?rows.map(m=>({Kind:intakeKind,Review:'Needs clarification','Message ID':m.id,'Gmail thread ID':m.id,Subject:m.payload.headers[0].value})):[];
  const result=await query(kind,{tables:{intake},threads});
  assert.deepEqual(result.items.map(i=>i.messageId),parentQuestions.map(m=>m.id),intakeKind||'flagged only');
 }
});

test('saved report history excludes technical office alerts even when the source message is gone',async()=>{
 const {filterReportItems}=await import('../private-attendance/attention-inbox.mjs');
 const rows=[...officeAlerts,...parentQuestions],threads=Object.fromEntries(rows.map(m=>[m.id,[m]]));
 const items=rows.map(m=>({key:m.id,messageId:m.id,title:m.payload.headers[0].value,reopened:true,completed:false}));
 for(const data of [{threads},{}])for(const [kind,status] of [['inquiries','Awaiting reply'],['other','Follow-up requested']]){
  const page=await filterReportItems({items:items.map(i=>({...i,status})),next:'later'},kind,fixture(data));
  assert.deepEqual(page.items.map(i=>i.messageId),parentQuestions.map(m=>m.id));
  assert.equal(page.next,'later');
 }
});

test('reopened history respects current admin filing and keeps the parent payment inquiry',async()=>{
 const {filterReportItems}=await import('../private-attendance/attention-inbox.mjs');
 const admin=incoming(1,'Payment question','operator@example.test',['INBOX','IMPORTANT',filingLabels['Admin/Payroll']]);
 const family=incoming(2,"Payment question for my child's winter soccer camp",'parent@example.test',['INBOX','IMPORTANT']);
 const data=fixture({labels:filingLabels,threads:{[admin.id]:[admin],[family.id]:[family]}});
 const rows=[admin,family].map(m=>({key:m.id,messageId:m.id,title:m.payload.headers[0].value,completed:false,reopened:true}));
 const page=await filterReportItems({items:rows,next:'next-page'},'inquiries',data);
 assert.deepEqual(page.items.map(item=>item.key),[family.id]);
 assert.equal(page.items[0].reopened,true);
 assert.equal(page.next,'next-page');
});

test('saved merchant payout notices are excluded by subject even when the provider is unnamed',async()=>{
 const {filterReportItems}=await import('../private-attendance/attention-inbox.mjs');
 const page={items:[{title:'Your CA$100.00 payout for Star Soccer is on the way',status:'Follow-up requested'},
  {title:'Interac e-Transfer: A parent sent you $60.00',status:'Review the payment match'}]};
 assert.deepEqual((await filterReportItems(page,'other',{labels:{}})).items,[page.items[1]]);
});

test('a full page of hidden manual items still leads to the next parent follow-up',async()=>{
 const messages=Array.from({length:13},(_,n)=>incoming(n+1,'Camp pickup','parent@example.test',
  n===12?['INBOX']:['INBOX',filingLabels.Admin]));
 const intake=messages.map(m=>({'Message ID':m.id,Kind:'Other',Subject:'Camp pickup',Review:'Needs clarification'}));
 const fixture={tables:{intake},messages,labels:filingLabels};
 const first=await query('other',fixture),second=await query('other',fixture,first.next);
 assert.deepEqual(first.items,[]);
 assert.match(first.next,/^[a-zA-Z0-9_=-]+$/);
 assert.deepEqual(second.items.map(i=>i.messageId),[messages[12].id]);
 assert.equal(second.next,null);
});

test('report completions persist across reads, reopen for new mail, and keep transfer reminders grouped',async()=>{
 const {reportCompletions}=await import('../private-attendance/report-completions.mjs');
 const marks=new Map(),storage={
  get:async keys=>Array.isArray(keys)?new Map(keys.filter(key=>marks.has(key)).map(key=>[key,marks.get(key)])):marks.get(keys),
  put:async(key,value)=>marks.set(key,value),delete:async key=>marks.delete(key)
 };
 const reports=()=>reportCompletions(storage,'fixture-secret');
 const row=async(kind,messageId)=>(await reports().include(kind,{items:[{key:'same-thread',messageId}]})).items[0];
 for(const kind of ['other','inquiries','payments','registrations']){
  const first=await row(kind,'message1');assert.equal(first.completed,false);
  await reports().set(kind,first.completionToken,true);
  await reports().set(kind,first.completionToken,true);
  assert.equal((await row(kind,'message1')).completed,true);
  assert.equal((await row(kind,'message2')).completed,['payments','registrations'].includes(kind));
  await assert.rejects(reports().set('different-category',first.completionToken,false),/INVALID_REQUEST/);
  await reports().set(kind,first.completionToken,false);
  assert.equal((await row(kind,'message1')).completed,false);
 }
});

test('saved rows can be found and reopened after leaving the live report; legacy marks and archive pages stay distinct',async()=>{
 const {reportCompletions}=await import('../private-attendance/report-completions.mjs');
 const marks=new Map(),storage={
  get:async keys=>Array.isArray(keys)?new Map(keys.filter(k=>marks.has(k)).map(k=>[k,marks.get(k)])):marks.get(keys),
  put:async(k,v)=>marks.set(k,v),delete:async k=>marks.delete(k),
  list:async({prefix,startAfter='',limit})=>new Map([...marks].filter(([k])=>k.startsWith(prefix)&&k>startAfter).sort(([a],[b])=>a<b?-1:1).slice(0,limit))
 };
 const reports=()=>reportCompletions(storage,'fixed-secret');
 const row=async n=>(await reports().include('inquiries',{items:[{key:'thread',messageId:String(n),title:'Session question '+n,status:'Awaiting reply',date:'2026-11-21',href:'https://mail.google.com/#all/'+n}]})).items[0];
 const first=await row(1),second=await row(2);
 await assert.rejects(reports().set('inquiries',first.completionToken,true,second.receipt),/INVALID_REQUEST/);
 await reports().set('inquiries',first.completionToken,true,first.receipt);
 const [saved]=(await reports().history('inquiries')).items;
 assert.equal(saved.title,first.title);assert.equal(saved.href,first.href);assert.ok(saved.completedAt);
 assert.deepEqual((await reports().history('payments')).items,[]);
 assert.equal((await row(2)).completed,false);
 await reports().set('inquiries',saved.completionToken,false,saved.receipt);
 assert.equal((await reports().history('inquiries')).items[0].reopened,true);
 await reports().set('inquiries',second.completionToken,true);
 assert.equal((await row(2)).completed,true);
 assert.equal((await reports().history('inquiries')).items.find(i=>i.messageId==='2').completedAt,null);
 for(let i=3;i<=52;i++){const r=await row(i);await reports().set('inquiries',r.completionToken,true,r.receipt);}
 const page=await reports().history('inquiries'),next=await reports().history('inquiries',page.next);
 assert.equal(page.items.length,50);assert.equal(next.items.length,2);assert.equal(next.next,null);
 assert.equal(new Set([...page.items,...next.items].map(i=>i.completionToken)).size,52);
});

test('acknowledgment and advertising classification preserve new questions and unmatched senders',async()=>{
 const {inquiryDisposition}=await import('../private-attendance/attention-inbox.mjs');
 const sent=message(1,['SENT'],'Confirmation');sent.payload.headers.push({name:'To',value:'Parent <parent@example.test>'});
 const incoming=text=>({payload:{mimeType:'text/plain',headers:[{name:'From',value:'Parent <parent@example.test>'}],body:{data:Buffer.from(text).toString('base64url')}}});
 assert(inquiryDisposition(incoming('👍\n\nParent reacted via Gmail'),sent).automaticCompletion);
 assert.deepEqual(inquiryDisposition(incoming('👍 Thanks. Can we change the date?'),sent),{});
 assert.deepEqual(inquiryDisposition(incoming('👍\n\nParent reacted via Gmail'),null),{});
 assert.equal(inquiryDisposition(incoming('Our publication offers your ad. Would you like a brochure?')).category,'advertising');
 assert.deepEqual(inquiryDisposition(incoming('Could you send a brochure about camp?')),{});
 assert.equal(inquiryDisposition(incoming('Hello,\nPassword: FICTIONAL\nThank you\nBest Regards\nParent'),sent).paymentPassword,true);
 assert.deepEqual(inquiryDisposition(incoming('Password: FICTIONAL\nCan we change the day?'),sent),{});
});

test('payment passwords close only against the exact confirmed booking and verified full allocation',async()=>{
 const source=message(1,[],'Registration'),confirm=message(2,['SENT'],'Confirmed'),reply=message(3,[],'Re: Confirmed');
 confirm.payload.headers.push({name:'To',value:'parent@example.test'});
 reply.payload.headers.push({name:'From',value:'Parent <parent@example.test>'});
 reply.payload.mimeType='text/plain';reply.payload.body={data:Buffer.from('Password: FICTIONAL').toString('base64url')};
 const tables={intake:[{'Message ID':id(1),'Gmail thread ID':id(1),Kind:'Question'}],
 registrations:[{'Parent email':'parent@example.test','Confirmation Gmail ID':id(2),Booking:['booking']}],
 bookings:[{'Booking status':'Accepted','Charge CAD':30,Family:['family']}],
 payments:[{Verification:'Verified',Direction:'Incoming',Method:'E-transfer',Family:['family']}],
 allocations:[{Booking:['booking'],Payment:['payment'],'Applied CAD':30,'Review status':'Verified allocation'}]};
 const context=fixture({tables,threads:{[id(1)]:[source,confirm,reply]}});
 context.ledger.list=async name=>(tables[name]||[]).map(fields=>({fields,id:{bookings:'booking',payments:'payment'}[name]||id(100)}));
 const {attentionPage}=await import('../private-attendance/attention-inbox.mjs');
 assert((await attentionPage(context,'inquiries')).items[0].automaticCompletion);
 tables.allocations[0]['Applied CAD']=20;
 assert.equal((await attentionPage(context,'inquiries')).items[0].automaticCompletion,undefined);
 tables.allocations[0]['Applied CAD']=30;tables.payments[0].Verification='Unverified';
 assert.equal((await attentionPage(context,'inquiries')).items[0].automaticCompletion,undefined);
});

test('automatic completion preserves its audit and an explicit reopen survives retries',async()=>{
 const {reportCompletions}=await import('../private-attendance/report-completions.mjs'),marks=new Map();
 const storage={get:async keys=>Array.isArray(keys)?new Map(keys.filter(k=>marks.has(k)).map(k=>[k,marks.get(k)])):marks.get(keys),put:async(k,v)=>marks.set(k,v)};
 const reports=()=>reportCompletions(storage,'fixture'),item={key:'thread',messageId:'1',title:'Reply',automaticCompletion:'Acknowledgment after a sent reply'};
 const row=async value=>(await reports().include('inquiries',{items:[value]})).items[0];
 const completed=await row(item);assert.equal(completed.completed,true);
 assert.equal((await row(item)).completedAt,completed.completedAt);
 await reports().set('inquiries',completed.completionToken,false,completed.receipt);
 assert.equal((await row(item)).completed,false);
 assert.equal((await row({key:'thread',messageId:'2',title:'New question'})).completed,false);
});

test('direct coaching-related advertising is separated from the other-email queue',async()=>{
 const pitch=incoming(44,'Soccer advertising space','Advertiser <ads@example.test>');
 pitch.payload.mimeType='text/plain';pitch.payload.body={data:Buffer.from('Our publication offers your ad. Request our brochure.').toString('base64url')};
 const result=await query('other',{threads:{[id(44)]:[pitch]}});
 assert.equal(result.items[0].category,'advertising');
});
