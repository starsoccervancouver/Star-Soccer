const {test}=require('node:test'),assert=require('node:assert/strict');
const {historyClub,populate,rid,payment,booking,original,sent,day,campTarget,campIntake}=require('./daily-history-fixture.cjs');
const changes=s=>s.store.get('SELECT total_changes() AS n').n;

test('native history retries only an exact unresolved camp registration, with a fresh owner check',async t=>{
 const calls=[];
 let mode='native';
 const club=await historyClub('pine',{ledgerReady:()=>mode,gmailSync:async(op,payload)=>{
  calls.push({op,payload});return {status:'review',private:'do not return'};
 }});
 t.after(()=>club.store.close());
 const db=club.routing.ledger,save=fields=>db.save('intake',{...campIntake,...fields},{key:'Message ID'});
 const {reference,messageId}=campTarget;
 const retry=(input=campTarget,role='owner',csrf='fixture')=>club.handler(new Request(club.origin+'/workspace/api/gmail-sync/retry-camp-placement',
  {method:'POST',body:JSON.stringify(input),headers:{Origin:club.origin,'Content-Type':'application/json','X-CSRF-Token':csrf,Cookie:'__Host-ss_staff='+role}}));
 const find=async(query=reference)=>(await club.history({query})).results[0];
 assert.equal((await retry()).status,409);
 await save({});
 const before=changes(club);
 assert.deepEqual((await find()).retryCampPlacement,campTarget);
 assert.match((await find(messageId)).lines.join(' '),/Next action · Check the dates/);
 assert.equal((await retry(campTarget,'coach')).status,403);
 assert.equal((await retry(campTarget,'owner','wrong')).status,403);
 assert.equal((await retry({...campTarget,wide:true})).status,400);
 assert.equal((await retry({reference,messageId:'not-mail'})).status,400);
 assert.equal((await retry({reference:'SS-WEEKLY-1234',messageId})).status,400);
 assert.equal((await retry({reference:reference+'C',messageId})).status,409);
 mode='airtable';
 assert.equal((await retry()).status,404);
 mode='native';
 assert.equal(calls.length,0);
 const response=await retry();
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{status:'review'});
 assert.deepEqual(calls,[{op:'retry-camp-placement',payload:campTarget}]);
 assert.equal(changes(club),before);
 for(const update of [{Kind:'Inquiry'},{Sender:'someone@example.test'},{Source:'Accepted inquiry via Gmail'},
   {Review:'Matched'},{Review:'Ignore'},{Review:'Duplicate'}]){
  await save(update);
  assert.equal((await find(messageId)).retryCampPlacement,undefined);
  assert.equal((await retry()).status,409);
 }
 await save({});
 const registration=fields=>db.save('registrations',{Reference:reference,'Source Gmail ID':messageId,...fields},{key:'Reference'});
 await registration({Status:'Needs review'});
 assert.deepEqual((await find()).retryCampPlacement,campTarget);
 for(const fields of [{Status:'Declined'},{Status:'Confirmed'},{Status:'Expected','Confirmation Gmail ID':sent}]){
  await registration(fields);
  assert.equal((await find()).retryCampPlacement,undefined);
  assert.equal((await retry()).status,409);
 }
 assert.equal(calls.length,1);
});

test('record history separates Gmail, intake, verified ledger transitions and sent observation across clubs without writes',async t=>{
 const {nativeId}=await import('../private-attendance/native-ledger.mjs');
 for(const slug of ['pine','lake']){
  const club=await historyClub(slug);t.after(()=>club.store.close());
  const {history,request,coach,reference}=club;
  const {observe,created,success}=await populate(club);
  assert.equal(success,true);
  const before=changes(club);
  assert.equal(await observe(),false);
  assert.equal(created(),1);
  const query={query:'PAY-'+reference},result=await history(query);
  assert.equal(result.total,1);
  const [row]=result.results;
  assert.deepEqual(row.links.map(l=>l.id),[original,sent]);
  assert.match(row.lines.join(' '),/original.*Needs clarification.*Resolved.*fully allocated.*receipt sent/);
  assert.deepEqual(row.timing.stamps.map(s=>s.at),[
   day+'T09:00:01.123Z',day+'T09:01:00.010Z',null,day+'T09:04:01.123Z',day+'T09:06:01.123Z',
   day+'T09:06:01.923Z',day+'T09:16:55.000Z',day+'T09:17:00.000Z'
  ]);
  assert.deepEqual(row.timing.durations.map(x=>x.ms),[360000,120000]);
  assert.equal((await history({query:sent})).total,1);
  for(const id of [payment,nativeId(slug,'Payments',payment)]){
   const detail=await request({kind:'payments',id});
   assert.equal(detail.status,200);
   assert.deepEqual(await detail.json(),result);
  }
  const other=slug==='pine'?'lake':'pine';
  assert.equal((await history({query:'PAY-'+other+'-Q27'})).total,0);
  assert.equal((await (await request({kind:'payments',id:nativeId(other,'Payments',payment)})).json()).total,0);
  assert.equal((await request({kind:'families',id:payment})).status,400);
  assert.equal((await request({kind:'payments',id:payment,query:'Q27'})).status,400);
  assert.equal((await request(query,'coach')).status,403);
  assert.equal((await request({kind:'payments',id:payment},'coach')).status,403);
  await assert.rejects(history({actor:coach,...query}),/OWNER_ONLY/);
  await assert.rejects(history({baseId:other,...query}),/HISTORY_SOURCE_MISMATCH/);
  const [legacy]=(await history({record:{kind:'payments',id:rid(13)}})).results;
  assert(legacy.timing.stamps.every(s=>s.at===null));
  assert(legacy.timing.durations.every(s=>s.ms===null));
  club.decisions.set('owner-review:v1:payment:'+original,{value:'review'});
  assert.match((await history(query)).results[0].lines.join(' • '),/Owner reopened review/);
  assert.equal(changes(club),before);
 }
});

test('a consumed confirmation survives subject and thread changes, rejects quoted, conflicting or misaddressed evidence, and cannot redraft',async t=>{
 const {observeDraftSend,processDraft}=await import('../private-attendance/draft-job.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const club=await historyClub('pine');t.after(()=>club.store.close());
 const {recipient,actor,set,history}=club,db=club.routing.ledger,owner=actor.email;
 const key='Confirmation:'+booking,draftId='draft-201',reference=marker(key);
 const draft={'Email key':key,'Email kind':'Confirmation','Gmail draft ID':draftId,'Gmail thread ID':original,Recipient:recipient,Status:'Draft'};
 set('09:04:01.123');
 await db.save('draftLog',draft,{key:'Email key',activity:{firstDraftAt:day+'T09:04:01.123Z'}});
 const compact={id:sent,threadId:'ad00000000000b',labelIds:['SENT'],internalDate:String(club.clock()+60000),
  payload:{mimeType:'text/plain',headers:[{name:'To',value:recipient},{name:'Subject',value:'Your place is confirmed'},{name:'From',value:owner}],
   body:{data:Buffer.from('Email reference: '+reference).toString('base64url')}}};
 let active=true;
 const storage={get:async()=>({draftId,to:recipient})};
 const mail={getDraft:async()=>active?{id:draftId,message:{threadId:original}}:null,
  sent:async id=>id,create:async()=>assert.fail('Unexpected replacement draft')};
 const observe=message=>observeDraftSend({message,db,storage,mail,owner});
 const before=changes(club);
 assert.equal(await observe(compact),false);
 active=false;
 for(const tagged of [false,true]){
  const candidate=structuredClone(compact);
  if(tagged)candidate.payload.headers.find(h=>h.name==='Subject').value+=' | '+reference;
  const conflicting=marker('Confirmation:'+rid(12));
  const badCases=[
   m=>m.payload.headers.push({name:'Cc',value:'extra@pine.test'}),
   m=>m.payload.headers.push({name:'Bcc',value:'extra@pine.test'}),
   m=>m.payload.headers.push({name:'To',value:'extra@pine.test'}),
   m=>m.payload.headers.push({name:'From',value:'other@pine.test'}),
   m=>m.payload.headers.push({name:'Message-ID',value:'<'+reference+'@starsoccer.ca>'},{name:'Message-ID',value:'<'+conflicting+'@starsoccer.ca>'}),
   m=>m.payload.headers.find(h=>h.name==='To').value='extra@pine.test, Guardian <'+recipient+'>',
   m=>m.payload.headers.find(h=>h.name==='From').value='other@pine.test',
   m=>m.payload.headers.push({name:'In-Reply-To',value:'earlier'}),
   m=>m.payload.headers.push({name:'Message-ID',value:'<'+conflicting+'@starsoccer.ca>'}),
   m=>m.payload.headers.push({name:'Subject',value:'Confirmation '+conflicting}),
   m=>m.payload.body.data=Buffer.from('Email reference: '+conflicting).toString('base64url'),
   m=>m.payload.body.data=Buffer.from('Forwarded message\nEmail reference: '+reference).toString('base64url')
  ];
  for(const edit of badCases){
   const wrong=structuredClone(candidate);edit(wrong);
   assert.equal(await observe(wrong),false,'conflicting '+(tagged?'tagged':'edited')+' message');
   const reader=draftMailbox({owner,read:async path=>path==='messages'?{messages:[{id:sent}]}:
    path.startsWith('threads/')?{messages:[wrong]}:wrong,fetchFn:async()=>assert.fail('No writes during lookup')});
   assert.equal(await reader.findSent(key,draft),null);
  }
 }
 for(const body of ['', 'Forwarded message\nEmail reference: '+reference,'Email reference: '+marker('Confirmation:'+rid(12))]){
  const wrong=structuredClone(compact);wrong.payload.body.data=Buffer.from(body).toString('base64url');assert.equal(await observe(wrong),false);
 }
 const lookup=draftMailbox({owner,read:async path=>path==='messages'?{messages:[{id:sent}]}:compact,
  fetchFn:async()=>assert.fail('No writes during reconciliation')});
 assert.equal(await lookup.findSent(key,draft),sent);
 assert.equal(changes(club),before);
 set('09:09:01.123');
 assert.equal(await observe(compact),true);
 const after=changes(club);
 assert.equal(await observe(compact),false);
 const [old]=await db.list('draftLog',['Status','Sent Gmail ID','Gmail draft ID']);
 await processDraft({c:{key},old:old.fields,mail,storage,db});
 assert.equal(changes(club),after);
 const [registration]=await db.list('registrations',['Confirmation Gmail ID']);
 assert.equal(registration.fields['Confirmation Gmail ID'],sent);
 const [row]=(await history({record:{id:booking,kind:'bookings'}})).results;
 assert.equal(row.links.filter(link=>link.id===sent).length,1);
 assert.equal(row.timing.durations[1].ms,120000);
 assert.equal(row.timing.stamps.find(s=>s.label==='Gmail Sent message').at,day+'T09:05:01.123Z');
});

test('a tagged legacy subject requires an unambiguous provider recipient and sender when verifying Sent',async()=>{
 const {draftMailbox}=await import('../private-attendance/draft-mailbox.mjs');
 const {marker}=await import('../private-attendance/draft-rules.mjs');
 const owner='owner@pine.test',recipient='guardian@pine.test',key='Confirmation:'+booking,reference=marker(key);
 const headers=[{name:'To',value:'Guardian <'+recipient+'>'},{name:'From',value:owner},{name:'Subject',value:'Confirmed | '+reference}];
 const message={id:sent,labelIds:['SENT'],payload:{mimeType:'text/html',headers,
  body:{data:Buffer.from('<p>Email reference: '+reference+'</p>').toString('base64url')}}};
 const mail=draftMailbox({owner,read:async path=>path==='messages'?{messages:[{id:sent}]}:message,
  fetchFn:async()=>assert.fail('No Gmail writes')});
 assert.equal(await mail.sent(sent,recipient),sent);
 assert.equal(await mail.findSent(key,{Recipient:recipient}),sent);
 for(const name of ['To','Cc','Bcc','From']){
  headers.push({name,value:'extra@pine.test'});
  assert.equal(await mail.sent(sent,recipient),null);
  headers.pop();
 }
 headers.shift();
 assert.equal(await mail.sent(sent,recipient),null);
});
