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

test('bridge requires pinned Google identity, denies writes by default, and refuses a test base',async()=>{
 const {handleStudioLedger}=await modulePromise;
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
});
