const assert=require('node:assert/strict');
const test=require('node:test');
const modulePromise=import('../private-attendance/studio-ledger.mjs');
const id=n=>'rec'+String(n).padStart(14,'0');
const gmailId='aabb778877665544';
const source={messageId:gmailId,operation:'lookup'};
const row=(n,fields)=>({id:id(n),fields});
const intake=row(1,{'Message ID':gmailId,Kind:'Question',Review:'New',Source:'Star Soccer Gmail',Family:[id(2)],Bookings:[id(3)],
 'Parent name':'Existing guardian','Body excerpt':'Pat Example asks about Friday training for Avery Example.','Next action':'Review the parent inquiry.'});
const booking=row(3,{'Booking reference':'SS-EXAMPLE','Booking status':'Accepted','Booking type':'Weekly',Player:[id(4)],Family:[id(2)],
 'First session':[id(5)],'Start date':'2026-12-04','Charge CAD':30,'Charge review':'Agreed','Verified applied CAD':20,'Balance CAD':10,'Payment Allocations':[id(7)]});
const payment=row(6,{Family:[id(2)],'Evidence reference':`Gmail ${gmailId}; Interac fixture`,Direction:'Incoming',Method:'E-transfer',
 Verification:'Verified','Amount CAD':50,'Payment date':'2026-11-29','Payment Allocations':[id(7),id(8)]});
const allocation=(n,b,amount)=>row(n,{Payment:[id(6)],Booking:[id(b)],'Review status':'Verified allocation','Amount CAD':amount,'Applied CAD':amount});
const session=row(5,{Session:'Friday training',Date:'2026-12-04',Time:'3:45 PM',Venue:'Field 1','Session status':'Confirmed'});

function ledger(tables){
 const writes=[];
 return {writes,
  async list(table,fields,filter){
   assert.ok(filter,'reads must be scoped');
   const rows=tables[table]||[];
   if(filter.includes('RECORD_ID()'))return rows.filter(r=>filter.includes(`'${r.id}'`));
   return rows;
  },
  async save(table,fields,{id}){
   writes.push({table,fields,id});
   Object.assign(tables[table].find(r=>r.id===id).fields,fields);
  }
 };
}

function durableStorage(){
 const entries=new Map();
 return {entries,
  async list({prefix,limit}){return new Map([...entries].filter(([key])=>key.startsWith(prefix)).slice(0,limit));},
  async put(key,value){entries.set(key,structuredClone(value));},
  async delete(keys){for(const key of [keys].flat())entries.delete(key);}
 };
}

test('verified linked booking and sibling allocations stay separate from the transfer total',async()=>{
 const {runStudioLedger}=await modulePromise;
 const second=row(9,{...booking.fields,'Booking reference':'SS-SIBLING',Player:[id(10)],'Payment Allocations':[id(8)]});
 const db=ledger({intake:[intake],bookings:[booking,second],sessions:[session],payments:[payment],allocations:[allocation(7,3,20),allocation(8,9,30)]});
 const result=await runStudioLedger(db,source);
 assert.equal(result.status,'matched');
 assert.equal(result.intakeRecorded,true);
 assert.equal(result.bookings[0].balanceCAD,10);
 assert.equal(result.bookings[0].session.venue,'Field 1');
 assert.equal(result.payments[0].amountCAD,50);
 assert.deepEqual(result.payments[0].allocations,[{bookingReference:'SS-EXAMPLE',amountCAD:20},{bookingReference:'SS-SIBLING',amountCAD:30}]);
 assert.deepEqual(await runStudioLedger(db,source),result);
 assert.deepEqual(db.writes,[]);
});

test('linked verified receipt can be read for an exact registration; unknown amounts stay null',async()=>{
 const {runStudioLedger}=await modulePromise;
 const db=ledger({registrations:[row(12,{'Source Gmail ID':gmailId,Booking:[id(3)],Family:[id(2)],Player:[id(4)]})],
  bookings:[row(3,{...booking.fields,'Charge CAD':undefined,'Verified applied CAD':undefined})],sessions:[session],
  payments:[row(6,{...payment.fields,'Evidence reference':'Gmail aabb998877665544; Interac fixture'})],allocations:[allocation(7,3,20)]});
 const result=await runStudioLedger(db,source);
 assert.equal(result.bookings[0].chargeCAD,null);
 assert.equal(result.bookings[0].balanceCAD,null);
 assert.equal(result.payments[0].amountCAD,50);
 assert.equal(result.payments[0].allocations.length,1);
 assert.deepEqual(db.writes,[]);
});

test('unverified notices, unrelated IDs and duplicate exact matches cannot report a receipt',async()=>{
 const {runStudioLedger}=await modulePromise;
 const db=ledger({payments:[row(6,{...payment.fields,Verification:'Unverified'}),row(8,{...payment.fields,'Evidence reference':`Interac ${gmailId};`})]});
 assert.deepEqual(await runStudioLedger(db,source),{status:'pending',intakeRecorded:false,bookings:[],payments:[]});
 assert.deepEqual(await runStudioLedger(ledger({intake:[intake,{...intake,id:id(13)}]}),source),{status:'ambiguous'});
});

test('inquiry preview writes nothing and repeated enrichment cannot overwrite known values or duplicate a note',async()=>{
 const {runStudioLedger}=await modulePromise;
 const db=ledger({intake:[structuredClone(intake)]});
 const details={parentName:'Pat Example',playerName:'Avery Example',requestedTraining:'Saturday camp',notes:'Asks about Friday training.'};
 const expected=['Player name','Next action'];
 assert.deepEqual(await runStudioLedger(db,{...source,operation:'preview',details}),{status:'preview',fields:expected});
 assert.deepEqual(db.writes,[]);
 assert.deepEqual(await runStudioLedger(db,{...source,operation:'enrich',details}),{status:'saved',fields:expected});
 assert.deepEqual(await runStudioLedger(db,{...source,operation:'enrich',details}),{status:'unchanged',fields:[]});
 assert.deepEqual(db.writes,[{table:'intake',id:id(1),fields:{'Player name':'Avery Example',
  'Next action':'Review the parent inquiry.\n\nStudio inquiry note (review): Asks about Friday training.'}}]);
});

test('pending Studio enrichment survives the Gmail intake race and writes one scrubbed exact-ID note on replay',async()=>{
 const {deferStudioInquiry,replayStudioInquiries,runStudioLedger}=await modulePromise;
 const storage=durableStorage(), rows=[],db=ledger({intake:rows});
 const operation={messageId:gmailId,operation:'enrich',details:{parentName:'Parent Example',notes:'Asks about Friday training.',other:'ignore me','requestedTraining':'parent@example.test'}};
 assert.deepEqual(await runStudioLedger(db,operation),{status:'pending'});
 await deferStudioInquiry(storage,operation,0);
 await deferStudioInquiry(storage,{...operation,details:{notes:'A repeated Gemini run',playerName:'Avery Example'}},1);
 assert.equal(storage.entries.size,1);
 assert.deepEqual([...storage.entries.values()][0].details,{parentName:'Parent Example',notes:'Asks about Friday training.',playerName:'Avery Example'});
 await replayStudioInquiries(storage,db,0);
 assert.equal(storage.entries.size,1);
 assert.equal(db.writes.length,0);
 rows.push(row(2,{...intake.fields,'Message ID':'aabb778877665545'}),structuredClone(intake));
 await replayStudioInquiries(storage,db,119999);
 assert.equal(db.writes.length,0);
 await replayStudioInquiries(storage,db,120000);
 await replayStudioInquiries(storage,db,86400000);
 assert.equal(storage.entries.size,0);
 assert.equal(db.writes.length,1);
 assert.equal(db.writes[0].id,intake.id);
 assert.equal(db.writes[0].fields['Player name'],'Avery Example');
 assert.equal(db.writes[0].fields['Next action'],'Review the parent inquiry.\n\nStudio inquiry note (review): Asks about Friday training.');
 assert.equal(rows[0].fields['Next action'],'Review the parent inquiry.');
});

test('Studio pending replays are bounded, expiry prevents stale writes, and errors retain only the failed inquiry',async()=>{
 const {deferStudioInquiry,replayStudioInquiries}=await modulePromise;
 const storage=durableStorage(), dates=[0,1,2,3,4], messageIds=dates.map(n=>'abcdef12345'+n);
 for(const [index,messageId] of messageIds.entries())await deferStudioInquiry(storage,{messageId,details:{notes:'A note.'}},index);
 const rows=messageIds.flatMap((messageId,index)=>index===1?[]:[row(21+index,{...intake.fields,'Message ID':messageId,Kind:'Registration candidate'})]);
 rows.push(row(28,{...intake.fields,'Message ID':messageIds[2]}));
 const db=ledger({intake:rows});let reads=0;
 const list=db.list;
 db.list=async(table,fields,query)=>{
  reads++;
  if(query.includes(messageIds[1]))throw Error('AIRTABLE_503');
  return list(table,fields,query);
 };
 await replayStudioInquiries(storage,db,4);
 assert.equal(reads,3);
 assert.equal(storage.entries.size,3);
 assert.ok([...storage.entries.keys()].some(key=>key.endsWith(messageIds[1])));
 await replayStudioInquiries(storage,db,5);
 assert.equal(reads,5);
 assert.equal(storage.entries.size,1);
 await replayStudioInquiries(storage,db,86400001);
 assert.equal(storage.entries.size,0);
 assert.equal(reads,5);
 assert.deepEqual(db.writes,[]);
});

test('bridge requires pinned Google identity, denies writes by default, and refuses a test base',async()=>{
 const {handleStudioLedger,deferStudioInquiry}=await modulePromise;
 const request=payload=>new Request('https://attendance.starsoccer.ca/workspace/api/studio-ledger',{method:'POST',
  headers:{'Content-Type':'application/json',Authorization:'Bearer header.payload.signature'},body:JSON.stringify(payload)});
 const env={STUDIO_LEDGER_AUDIENCE:'test-client',STUDIO_LEDGER_SUBJECT:'test-owner',AIRTABLE_TOKEN:'test-only',AIRTABLE_CONFIG:JSON.stringify({baseId:'appnaG94HQpEaRios'})};
 const claims={aud:'test-client',sub:'test-owner',email:'romeo@starsoccer.ca',email_verified:true};
 const valid=async(_token,_keys,options)=>{
  assert.ok(options.issuer.includes('https://accounts.google.com'));
  assert.deepEqual(options.algorithms,['RS256']);
  assert.equal(options.audience,'test-client');
  return {payload:claims};
 };
 const unopened=()=>assert.fail('ledger must not open');
 assert.equal((await handleStudioLedger(request(source),{},valid,unopened)).status,404);
 assert.equal((await handleStudioLedger(request(source),env,async()=>({payload:{...claims,sub:'wrong'}}),unopened)).status,403);
 assert.equal((await handleStudioLedger(request({...source,operation:'enrich'}),env,valid,unopened)).status,403);
 assert.equal((await handleStudioLedger(request(source),{...env,AIRTABLE_CONFIG:'{"baseId":"test"}'},valid,unopened)).status,503);
 assert.equal((await handleStudioLedger(request(source),env,valid,()=>ledger({}))).status,200);
 const storage=durableStorage(), defer=payload=>deferStudioInquiry(storage,payload,0);
 const writeEnv={...env,STUDIO_LEDGER_NOTES:'true',LIVE_AIRTABLE_WRITES:'true'};
 for(const operation of ['lookup','preview']){
  assert.equal((await handleStudioLedger(request({...source,operation,details:{notes:'Question about camp.'}}),writeEnv,valid,()=>ledger({}),defer)).status,200);
 }
 assert.equal(storage.entries.size,0);
 const result=await handleStudioLedger(request({...source,operation:'enrich',details:{notes:'Question about camp.'}}),writeEnv,valid,
  ()=>({list:async()=>{throw Error('AIRTABLE_503');}}),defer);
 assert.deepEqual(await result.json(),{status:'pending'});
 assert.equal(storage.entries.size,1);
});

test('inquiry drafting requires the pinned owner and draft-only live ledger; callers cannot supply recipients',async()=>{
 const {handleStudioLedger}=await modulePromise;
 const env={STUDIO_LEDGER_AUDIENCE:'client',STUDIO_LEDGER_SUBJECT:'owner',AIRTABLE_TOKEN:'fixture',
  AIRTABLE_CONFIG:'{"baseId":"appnaG94HQpEaRios"}',LIVE_AIRTABLE_WRITES:'true',LIVE_EMAIL_SENDS:'false'};
 const calls=[];
 const call=(body,config=env,subject='owner')=>handleStudioLedger(new Request('https://example.test/ledger',{
  method:'POST',headers:{Authorization:'Bearer header.payload.signature','Content-Type':'application/json'},body:JSON.stringify(body)}),
  config,async()=>({payload:{aud:'client',sub:subject,email:'romeo@starsoccer.ca',email_verified:true}}),null,null,null,null,
  async input=>{calls.push(input);return {status:'drafted'};});
 const payload={messageId:gmailId,operation:'reply-draft',replyBody:' An unsent reply '};
 assert.equal((await call(payload,env,'other')).status,403);
 assert.equal((await call(payload,{...env,LIVE_EMAIL_SENDS:'true'})).status,403);
 assert.equal((await call(payload,{...env,AIRTABLE_CONFIG:'{"baseId":"fictional"}'})).status,503);
 assert.equal((await call({...payload,to:'someone@example.test'})).status,400);
 assert.equal((await call({...payload,replyBody:'x'.repeat(3001)})).status,400);
 assert.equal((await call({...payload,operation:'reply-check'})).status,400);
 assert.equal((await call(payload)).status,200);
 assert.deepEqual(calls,[{...payload,replyBody:'An unsent reply'}]);
});

test('Studio can only queue the existing draft-only worker for the live base and pinned owner',async()=>{
 const {handleStudioLedger}=await modulePromise;
 const env={STUDIO_LEDGER_AUDIENCE:'client',STUDIO_LEDGER_SUBJECT:'owner',AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:'{"baseId":"appnaG94HQpEaRios"}',LIVE_AIRTABLE_WRITES:'true',LIVE_EMAIL_SENDS:'false'};
 const calls=[];
 const run=(body,config=env,subject='owner')=>handleStudioLedger(new Request('https://example.test/studio-ledger',{
  method:'POST',headers:{Authorization:'Bearer header.payload.signature','Content-Type':'application/json'},body:JSON.stringify(body)}),
  config,async()=>({payload:{aud:'client',sub:subject,email:'romeo@starsoccer.ca',email_verified:true}}),
  ()=>assert.fail('draft requests must not open a second ledger'),null,null,async op=>{calls.push(op);return {status:'queued'};});
 const request={operation:'draft-queue'};
 assert.equal((await run({...request,messageId:gmailId})).status,400);
 assert.equal((await run({...request,to:'other@example.test'})).status,400);
 assert.equal((await run(request,env,'other')).status,403);
 assert.equal((await run(request,{...env,LIVE_EMAIL_SENDS:'true'})).status,403);
 assert.equal((await run(request,{...env,AIRTABLE_CONFIG:'{"baseId":"staging"}'})).status,503);
 assert.deepEqual(calls,[]);
 assert.equal((await run({operation:'draft-status'})).status,200);
 assert.equal((await run(request)).status,200);assert.deepEqual(calls,['draft-status','draft-queue']);
});

test('Studio retries share the quarter-hour request and the Gmail alarm recovers missed checks',async()=>{
 const {studioDraftControl,studioDraftKey,draftRunDue}=await import('../private-attendance/studio-draft-check.mjs');
 const now=Date.parse('2026-12-06T19:32:00Z'),day='2026-12-06',previous={sourcesChecked:true,renewals:day};
 const map=new Map([['refresh',true],['filing:enabled',true],['mail-drafts:baseline:v1',{at:'2026-11-01'}]]);
 let alarm=null;
 const st={get:async k=>structuredClone(map.get(k)),put:async(k,v)=>map.set(k,structuredClone(v)),getAlarm:async()=>alarm,setAlarm:async t=>{alarm=t}};
 assert.equal((await studioDraftControl(st,'draft-status',now)).status,'ready');assert.equal(alarm,null);
 const queued=await studioDraftControl(st,'draft-queue',now);assert.equal(queued.status,'queued');
 assert.deepEqual(await studioDraftControl(st,'draft-queue',now+2000),queued);assert.equal(alarm,now+1000);
 const filled=map.get(studioDraftKey),opts={previous,now,last:now-8*60000,studio:filled,pollInterval:120000};
 assert.equal(draftRunDue(opts),'booking-mail');
 assert.equal(draftRunDue({...opts,last:now-1000}),'current');
 assert.equal(draftRunDue({...opts,last:now-1000,registrationPending:true}),'booking-mail');
 assert.equal(draftRunDue({...opts,last:now-1000,draftError:'GMAIL_503'}),'all');
 assert.equal(draftRunDue({...opts,urgent:true}),'all');
 assert.equal(draftRunDue({...opts,previous:{...previous,renewals:'2026-12-05'}}),'all');
 const done={...filled,completedAt:now+4000,pendingAt:null};map.set(studioDraftKey,done);
 assert.equal((await studioDraftControl(st,'draft-queue',now+5000)).status,'checked');
 assert.equal(draftRunDue({...opts,studio:done} ),null);
 assert.equal(draftRunDue({...opts,studio:done,registrationPending:true}),'booking-mail');
 assert.equal(draftRunDue({...opts,studio:done,now:now+21*60000}),'all');
 map.set('filing:enabled',false);
 assert.equal((await studioDraftControl(st,'draft-queue',now+30*60000)).status,'unavailable');
});
