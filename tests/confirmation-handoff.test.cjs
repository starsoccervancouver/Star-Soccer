const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {quote}=require('../winter-camps.js');

const owner='coach@example.test',to='parent@example.test',child='Example Player';
const ref='SS-CAMP-EXAMPLE-001',sourceId='1000000000000abc',key='Confirmation:b';
const received='2026-12-17T16:00:00.000Z',version='SS-CAMP-DROPIN-V1';
const subject='Star Soccer camp registration confirmed';
const pending='Player placed on the verified dated roster. Owner confirmation draft pending.';
const signature='<div class="gmail_signature"><img src="signature"><a href="https://starsoccer.ca">Star Soccer</a></div>';
const footer='<p>Thanks,<br>Romeo</p><td>'+signature+'</td>';
const template='<img src="logo"><h1>Registration confirmed</h1><img src="field"><p>Thanks for registering! {{PLAYER_NAMES}}</p><p>The fee is {{PRICE_PER_PLAYER}}</p>'+footer;
const headers=values=>Object.entries(values).map(([name,value])=>({name,value}));
const body=html=>({data:Buffer.from(html).toString('base64url')});
function message(html,title=subject){
 return {id:'sent1',labelIds:['SENT'],payload:{headers:headers({From:owner,To:to,Subject:title}),mimeType:'text/html',body:body(html)}};
}

async function setup(sender={sendAsEmail:owner,verificationStatus:'accepted',signature}){
 const {runDraftJob,observeDraftSend}=await import('../private-attendance/draft-job.mjs');
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const camp=quote({week:'christmas',kind:'dropin',slot:'pm',age:'10',dates:['2026-12-23','2026-12-24']},new Date(received));
 const keys=camp.sessions.map(s=>s.key).join('; '),dates=camp.dates.join(', ');
 const original={id:sourceId,internalDate:String(Date.parse(received)),labelIds:['INBOX'],payload:{mimeType:'text/plain',
  headers:headers({From:'noreply@formspree.io',Subject:'Star Soccer camp registration',
   'Authentication-Results':'mx.google.com; dmarc=pass header.from=formspree.io'}),
  body:body(['Registration version: '+version,'Client reference: '+ref,'Player name: '+child,'Player age: 10',
   'Parent email: '+to,'Covered dates: '+dates,'Camp week ID: christmas','Camp slot: pm','Camp session keys: '+keys,'Price CAD: 120'].join('\n'))}};
 const registration={Reference:ref,'Registration kind':version,'Source Gmail ID':sourceId,'Received at':received,Child:child,
  'Parent email':to,'Camp session keys':keys,Booking:['b'],Family:['f'],Player:['p'],Status:'Expected','Processing notes':pending};
 const booking={'Booking reference':ref,'Source booking ID':'gmail-camp:'+ref,'Booking type':'Drop-in','Booking status':'Accepted',
  'Start date':camp.dates[0],'Covered dates':dates,'Charge CAD':120,'Charge review':'Agreed','Verified applied CAD':0,
  Player:['p'],Family:['f'],'First session':['s0'],Attendance:['a0','a1']};
 const intake={'Message ID':sourceId,Kind:'Registration candidate',Review:'Matched','Web client reference':ref,Family:['f']};
 const data={payments:[],allocations:[],draftLog:[],intake:[{id:'i',fields:intake}],bookings:[{id:'b',fields:booking}],registrations:[{id:'r',fields:registration}],
  families:[{id:'f',fields:{Email:to,Players:['p'],Bookings:['b'],'Website Registrations':['r']}}],
  players:[{id:'p',fields:{Player:child,Family:['f'],'Player status':'Active'}}],
  sessions:camp.sessions.map((s,i)=>({id:'s'+i,fields:{Session:'Winter camp','Source session ID':s.key,Date:s.date,
   Time:s.time,Venue:camp.location,'Session status':'Confirmed',Capacity:s.capacity,Attendance:['a'+i]}})),
  attendance:camp.sessions.map((s,i)=>({id:'a'+i,fields:{'Source coverage key':'gmail-camp:'+ref+':'+s.key,Player:['p'],Session:['s'+i],
   Booking:['b'],'Website Registrations':['r'],'Coverage state':'Active','Coverage approved':true,'Session date':s.date}})),
  templates:[{fields:{Template:'Camp Email Master',Version:'REVIEW05',HTML:template}}]};
 const roster={source:'Coach Desk',sessions:camp.sessions.map((s,i)=>({id:'s'+i,date:s.date,time:s.time,location:camp.location,
  status:'Confirmed',players:[{name:child,playerId:'p',attendanceId:'a'+i,kind:'camp'}]}))};
 const map=new Map([['mail-drafts:baseline:v1',{at:'2026-12-16T18:00:00Z',bookings:[],payments:[]}],
  ['mail-drafts:auto-formspree-since:v1',Date.parse('2026-12-16T18:00:00Z')]]);
 const storage={get:k=>map.get(k),put:(k,v)=>map.set(k,v),transaction:f=>f(storage)};
 const drafts=[],events=[],changes=[];
 const db={nativeCampPlacement:true,list:async n=>data[n],readCampRoster:async()=>{events.push('roster');return roster;},
  save:async(n,patch,{id})=>{
   if(n==='registrations'){assert.equal(id,'r');changes.push(patch);Object.assign(registration,patch);return;}
   assert.equal(n,'draftLog');
   if(!data.draftLog.length)data.draftLog.push({id:'log',fields:{}});
   Object.assign(data.draftLog[0].fields,patch);
  }};
 const mail={...draftMailbox({owner,read:async (path,params)=>{
  if(path==='settings/sendAs/'+encodeURIComponent(owner)){
   assert.match(Object.fromEntries(params).fields,/\bisPrimary\b/);
   return sender;
  }
  if(path==='messages/'+sourceId)return original;
  if(path==='messages')return {};
  assert.fail('Unexpected mailbox read '+path);
 }}),getDraft:async()=>drafts[0],create:async c=>{
  events.push('draft');const d={id:'d',message:{threadId:'t'},c};drafts.push(d);return d;
 }};
 const run=()=>runDraftJob({db,mail,storage,now:Date.parse('2026-12-18T18:00:00Z'),bookingMailOnly:true});
 return {db,mail,drafts,map,original,events,roster,registration,intake,changes,run,log:()=>data.draftLog[0].fields,
  observe:message=>observeDraftSend({message,db,storage,mail,owner})};
}

test('Gmail primary has no alias verification status, exact sender with a saved signature drafts once',async()=>{
 const s=await setup({sendAsEmail:owner.toUpperCase(),isPrimary:true,signature});
 await s.run();await s.run();
 assert.equal(s.drafts.length,1);assert.equal(s.log().Status,'Draft');assert.equal(s.log()['Gmail draft ID'],'d');
 assert.equal(s.drafts[0].c.from,owner);assert.ok(s.drafts[0].c.html.includes(signature));
 for(const invalid of [{isPrimary:false},{isPrimary:true,verificationStatus:'pending'},{isPrimary:true,signature:''},
  {isPrimary:true,sendAsEmail:to},{isPrimary:'true'},{verificationStatus:'pending'}]){
  const bad=await setup({sendAsEmail:owner,signature,...invalid});
  await bad.run();await bad.run();
  assert.equal(bad.drafts.length,0);assert.match(bad.log()['Review detail'],/No draft was created/);
 }
});

test('authentic camp waits for both exact Coach Desk seats, retries once and reconciles the clean subject from Sent',async()=>{
 const {mime}=await import('../private-attendance/draft-mailbox.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const s=await setup(),second=s.roster.sessions[1];
 second.id='other-ledger';await s.run();
 assert.equal(s.log().Status,'Review');assert.match(s.log()['Review detail'],/2026-12-24/);
 assert.equal(s.map.has('mail-drafts:lock:'+key),false);
 second.id='s1';await s.run();await s.run();
 assert.deepEqual(s.events,['roster','roster','draft']);
 const {c}=s.drafts[0],raw=Buffer.from(mime(c),'base64url').toString();
 assert.equal(Buffer.from(raw.match(/^Subject: =\?UTF-8\?B\?(.+)\?=$/m)[1],'base64').toString(),subject);
 assert.ok(raw.includes('Message-ID: <'+marker(key)+'@starsoccer.ca>'));
 assert.equal(c.from,owner);assert.ok(c.html.includes(footer));assert.match(c.html,/2026-12-23.*2026-12-24.*CAD \$120\.00/);
 assert.equal(s.registration['Processing notes'],pending);
 const sent=message(c.html);s.drafts.pop();s.mail.sent=async(id,recipient)=>recipient===to&&id===sent.id?id:null;
 assert.equal(await s.observe(sent),true);assert.equal(await s.observe(sent),false);
 await s.run();assert.equal(s.log().Status,'Sent');assert.equal(s.drafts.length,0);
 assert.deepEqual(s.changes,[{'Confirmation Gmail ID':sent.id,'Processing notes':'Owner confirmation recorded from Gmail. Payment is recorded separately.'}]);
});

test('a linked sent copy cannot trigger another draft or overwrite an owner note',async()=>{
 const s=await setup();s.registration['Processing notes']=pending+' Check with owner.';
 s.registration['Confirmation Gmail ID']='sent1';s.mail.sent=async id=>id;
 await s.run();await s.run();
 assert.equal(s.log().Status,'Sent');assert.deepEqual(s.changes,[]);assert.equal(s.drafts.length,0);
});

test('a held intake or a concurrent Sent reconciliation stops stale work before a claim',async()=>{
 const s=await setup();
 s.intake.Review='Needs clarification';await s.run();assert.match(s.log()['Review detail'],/intake/);
 s.intake.Review='Matched';s.mail.prior=async()=>{s.registration['Confirmation Gmail ID']='sent1';return false;};
 await s.run();assert.match(s.log()['Review detail'],/already has a sent confirmation/);
 s.mail.sent=async id=>id;await s.run();assert.equal(s.log().Status,'Sent');
 assert.equal(s.map.has('mail-drafts:lock:'+key),false);assert.deepEqual(s.events,[]);
 assert.deepEqual(s.changes,[{'Processing notes':'Owner confirmation recorded from Gmail. Payment is recorded separately.'}]);
});

test('missing native roster reader and unauthenticated source both hold the confirmation',async()=>{
 const s=await setup();delete s.db.readCampRoster;await s.run();
 assert.match(s.log()['Review detail'],/Coach Desk/);
 delete s.db.nativeCampPlacement;await s.run();assert.match(s.log()['Review detail'],/Coach Desk/);
 s.original.payload.headers.pop();await s.run();assert.match(s.log()['Review detail'],/Formspree/);
 assert.deepEqual(s.events,[]);
});

test('legacy signature keeps the exact same owner draft open when subject formatting changes',async()=>{
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const s=await setup();await s.run();const {c}=s.drafts[0];
 const legacy=['Star Soccer registration confirmed',ref,marker(key)].join(' | ');
 s.map.get('mail-drafts:lock:'+key).signature=createHash('sha256').update(JSON.stringify([to,legacy,c.html])).digest('hex');
 await s.run();assert.equal(s.log().Status,'Draft');assert.equal(s.drafts.length,1);
});

test('draft recovery accepts clean and legacy subjects but rejects recipients and competing correspondence markers',async()=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const tag=marker(key),draft={id:'d',message:message('Email reference: '+tag)};
 draft.message.labelIds=['DRAFT'];const payload=draft.message.payload;
 payload.headers=headers({To:to,Subject:subject,'Message-ID':'<'+tag+'@starsoccer.ca>'});
 const mail=draftMailbox({owner,read:async path=>path==='drafts'?{drafts:[{id:'d'}]}:draft});
 assert.equal((await mail.findManagedDraft(key,to)).id,'d');
 payload.headers[1].value='Star Soccer registration confirmed | '+ref+' | '+tag;
 assert.equal((await mail.findManagedDraft(key,to)).id,'d');
 assert.equal(await mail.findManagedDraft(key,'other@example.test'),null);
 payload.body=body('Email reference: '+marker('Confirmation:other'));
 assert.equal(await mail.findManagedDraft(key,to),null);
});

test('a new booking can follow a distinct managed confirmation, while ambiguity or the same booking blocks drafting',async()=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const s=await setup(),old='Email reference: '+marker('Confirmation:earlier');
 const hit=message(old+' Booking reference: SS-CAMP-OTHER');
 const {prior}=draftMailbox({owner,read:async(path,params)=>path==='messages'?
  {messages:new Map(params).get('q').includes('to:'+to)?[{id:hit.id}]:[]}:hit});
 s.mail.prior=prior;
 hit.payload.body=body(old+' Booking reference: '+ref);await s.run();assert.equal(s.log().Status,'Review');
 hit.payload.body=body(old);await s.run();assert.equal(s.log().Status,'Review');
 hit.payload.body=body(old+' Booking reference: SS-CAMP-OTHER');await s.run();assert.equal(s.log().Status,'Draft');
 assert.equal(s.drafts.length,1);
});
