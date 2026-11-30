const {test}=require('node:test'),assert=require('node:assert/strict');
const modulePromise=import('../private-attendance/airtable-roster.mjs');
const id=n=>'rec'+String(n).padStart(14,'0'),row=(n,fields)=>({id:id(n),fields});
function fixture(){return {observedAt:'2026-11-02T18:00:00Z',revision:1,tables:{sessions:[row(1,{Session:'Wednesday',Date:'2026-11-04',Time:'3:45 pm – 5:15 pm',Venue:'Connaught Park',Capacity:20,'Session status':'Planned','Weekly program':[id(9)],Attendance:[id(4)]})],players:[row(2,{Player:'Fictional player','Player status':'Active',Family:[id(3)]})],families:[row(3,{'Guardian name':'Fictional parent',Email:'fictional@example.com'})],bookings:[row(5,{'Booking type':'Drop-in','Booking status':'Accepted',Player:[id(2)],Family:[id(3)],'Covered dates':'2026-11-04'})],attendance:[row(4,{Player:[id(2)],Session:[id(1)],Booking:[id(5)],'Coverage state':'Active','Session date':'2026-11-04','Attendance status':'Present','RSVP status':'Not requested'})],enrollments:[row(6,{Player:[id(2)],Family:[id(3)],'Enrollment status':'Active','Weekly attendance email preference':'Enabled'})],registrations:[]}};}
test('real roster normalizer keeps guardian/player identity and physical attendance without inferring contact verification',async()=>{const {normalizeAirtableRoster}=await modulePromise,v=fixture(),r=normalizeAirtableRoster(v);assert.equal(r.history[0].physicalAttendance,'Present');assert.equal(r.snapshot.sessions[0].entries[0].emailVerified,false);assert.equal(r.snapshot.sessions[0].entries[0].reminderPreference,'enabled');assert.equal(r.snapshot.sessions[0].startAt,'2026-11-04T22:45:00.000Z');v.verifiedContacts={[id(3)]:{email:'fictional@example.com',evidence:'owner confirmed test contact'}};assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries[0].emailVerified,true);});
test('roster rejects wrong family, uncovered date, unknown booking kind and capacity drift',async()=>{const {normalizeAirtableRoster}=await modulePromise;for(const mutate of [v=>v.tables.bookings[0].fields.Family=[id(99)],v=>v.tables.attendance[0].fields['Session date']='2026-11-05',v=>delete v.tables.bookings[0].fields['Booking type'],v=>v.tables.sessions[0].fields.Capacity=21]){const v=fixture();mutate(v);assert.throws(()=>normalizeAirtableRoster(v));}});
test('an unlinked Coach Desk player occupies a seat without receiving a parent invitation',async()=>{
 const {normalizeAirtableRoster}=await modulePromise,v=fixture();
 v.tables.players[0].fields.Family=[];
 v.tables.attendance[0].fields['Source coverage key']='coach:'+id(1)+':'+id(2);
 const result=normalizeAirtableRoster(v);
 assert.equal(result.snapshot.sessions[0].entries.length,0);
 assert.equal(result.snapshot.sessions[0].ownerExpected,1);
 assert.equal(result.preferences.length,0);
});
test('a Coach Desk booking still permits parent invitations after a player gains a family',async()=>{
 const {normalizeAirtableRoster}=await modulePromise,v=fixture();
 v.tables.bookings[0].fields.Family=[];
 v.tables.attendance[0].fields['Source coverage key']='coach:'+id(1)+':'+id(2);
 assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries[0].familyId,id(3));
});
test('a player with no profile status can be added to an individual session without changing the profile',async()=>{
 const {normalizeAirtableRoster}=await modulePromise,v=fixture();
 delete v.tables.players[0].fields['Player status'];
 v.tables.attendance[0].fields['Source coverage key']='coach:'+id(1)+':'+id(2);
 assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries.length,1);
 delete v.tables.attendance[0].fields['Source coverage key'];
 assert.throws(()=>normalizeAirtableRoster(v),/UNKNOWN_PLAYER_STATUS/);
});
test('explicit pass registration confirms pass without subscribing to weekly reminders',async()=>{const {normalizeAirtableRoster}=await modulePromise,v=fixture();v.tables.registrations=[row(8,{'Registration kind':'SS-PASS-V1'})];v.tables.attendance[0].fields['Website Registrations']=[id(8)];assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries[0].kind,'pass');});
test('legacy enrollment coverage requires approved identity, exact program and dates',async()=>{const {normalizeAirtableRoster}=await modulePromise,v=fixture();delete v.tables.attendance[0].fields.Booking;v.tables.attendance[0].fields.Enrollment=[id(6)];Object.assign(v.tables.enrollments[0].fields,{'Billing approval':'Approved','Weekly program':[id(9)],'Effective from':'2026-10-01','Billing schedule':'Per session'});assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries[0].kind,'dropin');v.tables.enrollments[0].fields['Weekly program']=[id(10)];assert.throws(()=>normalizeAirtableRoster(v),/UNVERIFIED_ENROLLMENT/);});
test('opt-out wins over an enabled enrollment; unknown preference remains held',async()=>{const {normalizeAirtableRoster}=await modulePromise,v=fixture();v.tables.enrollments.push(row(7,{...v.tables.enrollments[0].fields,'Weekly attendance email preference':'Opted out'}));assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries[0].reminderPreference,'disabled');v.tables.enrollments=[];assert.equal(normalizeAirtableRoster(v).snapshot.sessions[0].entries[0].reminderPreference,'unknown');});
test('actual Airtable time labels including noon and shared PM suffix normalize safely',async()=>{const {sessionTimes,vancouverInstant}=await modulePromise;assert.deepEqual(sessionTimes('9 AM–noon'),['9:00 am','12:00 pm']);assert.deepEqual(sessionTimes('12:30–3:30 PM'),['12:30 pm','3:30 pm']);assert.equal(vancouverInstant('2026-12-21',sessionTimes('9 AM–noon')[0]),'2026-12-21T16:00:00.000Z');assert.throws(()=>sessionTimes('Ask coach'));});
test('custom invitations cannot take over rows linked to legacy Calendar RSVP reminders',async()=>{const {normalizeAirtableRoster}=await modulePromise,v=fixture();v.tables.attendance[0].fields['RSVP Reminders']=[id(15)];assert.throws(()=>normalizeAirtableRoster(v),/LEGACY_RSVP_OWNERSHIP_HOLD/);});
test('shared Airtable transport serializes reads and writes with a rate-limit gap',async()=>{const {createAirtableTransport}=await import('../private-attendance/airtable-transport.mjs'),starts=[];const transport=createAirtableTransport({intervalMs:25,fetchFn:async()=>{starts.push(Date.now());return new Response('{}');}});await Promise.all([transport('https://api.airtable.com/first'),transport('https://api.airtable.com/second'),transport('https://api.airtable.com/third')]);assert.equal(starts.length,3);assert(starts[1]-starts[0]>=20);assert(starts[2]-starts[1]>=20);});
test('reader completes pagination, limits private fields, detects collection drift, and selects exact session',async()=>{const {createRosterReader}=await modulePromise,v=fixture(),names=Object.keys(v.tables),tableMap=Object.fromEntries(names.map((name,i)=>[name,'tbl'+String(i).padStart(14,'0')]));let calls=0;const fetchFn=async url=>{calls++;const u=new URL(url),name=names.find(k=>u.pathname.endsWith(tableMap[k]));assert(u.searchParams.getAll('fields[]').length);return new Response(JSON.stringify({records:v.tables[name]}));};const reader=createRosterReader({baseId:'app00000000000000',token:'test-only',tableMap,fetchFn});const r=await reader.read(1,id(1));assert.equal(r.history.length,1);assert.equal(calls,9);await assert.rejects(()=>reader.read(2,'bad'),/EXACT_SESSION_REQUIRED/);const bad=createRosterReader({baseId:'app00000000000000',token:'test-only',tableMap,fetchFn:async url=>new Response(JSON.stringify({records:[],offset:'repeat'}))});await assert.rejects(()=>bad.read(2,id(1)),/AIRTABLE_PAGE_LIMIT/);});
test('preference adapter verifies exact family/player and writes only opt-out fields with readback',async()=>{const {createPreferenceAdapter}=await import('../private-attendance/preference-adapter.mjs');const fields={player:'fld00000000000001',family:'fld00000000000002',preference:'fld00000000000003',updatedAt:'fld00000000000004'},calls=[];let record={id:id(6),fields:{[fields.player]:[id(2)],[fields.family]:[id(3)]}};const adapter=createPreferenceAdapter({baseId:'app00000000000000',tableId:'tbl00000000000000',fields,token:'test',enabled:true,fetchFn:async(url,options)=>{calls.push(options);if(options.method==='PATCH'){const v=JSON.parse(options.body);assert.deepEqual(Object.keys(v.fields).sort(),[fields.preference,fields.updatedAt].sort());record.fields={...record.fields,...v.fields};}return new Response(JSON.stringify(record));}});const event={player_id:id(2),family_id:id(3),occurred_at:'2026-11-02T18:00:00Z'},targets=[{enrollmentId:id(6),playerId:id(2),familyId:id(3)}];assert((await adapter.deliver(event,targets)).delivered);await adapter.deliver(event,targets);assert.equal(calls.filter(c=>c.method==='PATCH').length,1);record.fields[fields.family]=[id(99)];await assert.rejects(()=>adapter.deliver(event,targets),/PREFERENCE_IDENTITY_CONFLICT/);});
test('overview scopes supporting tables to linked rows and preserves complete validated rosters',async()=>{
 const {createRosterReader}=await modulePromise;
 const {buildOwnerOverview}=await import('../private-attendance/owner-overview.mjs');
 const {tables}=fixture(),observedAt='2026-11-02T18:00:00.000Z';
 tables.registrations.push(row(70,{'Registration kind':'SS-PASS-V1'}));
 tables.attendance[0].fields['Website Registrations']=[id(70)];
 for(const name of ['players','families','bookings','registrations']){
  for(let i=0;i<210;i++)tables[name].push(row(1000+i,{}));
 }
 const names=Object.keys(tables), tableMap=Object.fromEntries(names.map((name,i)=>[name,'tbl'+String(i).padStart(14,'0')]));
 const source={baseId:'appnaG94HQpEaRios',tables:tableMap};
 const calls=[];
 let now=Date.parse(observedAt),firstPageGate=null;
 const reader=createRosterReader({baseId:source.baseId,token:'fictional',clock:()=>new Date(now),tableMap,fetchFn:async url=>{
  const t=names.find(k=>url.pathname.endsWith(tableMap[k]));
  const filter=url.searchParams.get('filterByFormula'),fields=url.searchParams.getAll('fields[]');
  const wanted=new Set(filter?.match(/rec[A-Za-z0-9]{14}/g));
  const source=(tables[t]||[]).filter(r=>!filter||wanted.has(r.id));
  const offset=Number(url.searchParams.get('offset')||0), records=source.slice(offset,offset+100).map(({id,fields:values})=>({
   id,fields:Object.fromEntries(Object.entries(values).filter(([name])=>fields.includes(name)))
  }));
  calls.push({table:t,filter,fields,count:records.length});
  if(firstPageGate)await firstPageGate.promise;
  return Response.json({records,...(offset+100<source.length?{offset:String(offset+100)}:{})});
 }});
 const snapshot=await reader.overview();
 assert.deepEqual(snapshot,buildOwnerOverview(tables,observedAt,{},source));
 for(const t of ['families','players','bookings','registrations']){
  const captured=calls.filter(c=>c.table===t);
  assert.equal(captured.length,1,t);assert.match(captured[0].filter,/RECORD_ID\(\)/);assert.equal(captured[0].count,1);
 }
 assert.equal(calls.length,9);assert.equal(calls.filter(c=>c.table==='sessions').length,2);assert.equal(calls.filter(c=>c.table==='attendance').length,2);
 assert.deepEqual(calls.find(c=>c.table==='bookings').fields,['Booking type','Booking status']);
 assert.equal(JSON.stringify(snapshot).includes('fictional@example.com'),false);
 calls.length=0;
 const warmBooks=await reader.sessionBooks({unpaid:true});
 assert.equal(calls.some(c=>c.table==='sessions'),false,'A cold Overview reuses its verified session pages');
 assert.equal(calls.some(c=>c.table==='attendance'),false,'The Operations Ledger also reuses its verified attendance pages');
 calls.length=0;
 await reader.sessionBooks({unpaid:true});
 assert.equal(calls.length,0,'A repeat Overview skips all ledger reads');
 assert.deepEqual(await reader.sessionBooks(),warmBooks);
 assert(calls.some(c=>c.table==='attendance'),'Opening the full Books still reads fresh attendance');
 calls.length=0;
 const beforePayment=reader.sessionBooks.revision();
 reader.sessionBooks.invalidate();
 assert.equal(reader.sessionBooks.revision(),beforePayment+1,'both Coach Desk entries can detect a read crossing a write');
 await reader.sessionBooks({unpaid:true});
 assert(calls.some(c=>c.table==='sessions'),'Invalidation reloads session data too');
 assert(calls.some(c=>c.table==='attendance'),'Invalidation reloads attendance too');
 tables.attendance[0].fields['Website Registrations']=[];calls.length=0;
 assert.deepEqual(await reader.overview(),buildOwnerOverview(tables,observedAt,{},source));
 assert(!calls.some(c=>c.table==='registrations'));
 // A dense linked set spans multiple ID batches and must remain complete.
 for(let i=0;i<110;i++){
  tables.sessions[0].fields.Attendance.push(id(3000+i));
  tables.attendance.push(row(3000+i,{Session:[id(1)],Player:[id(1000+i)],'Coverage state':'Active'}));
 }
 calls.length=0;
 assert.deepEqual(await reader.overview(),buildOwnerOverview(tables,observedAt,{},source));
 assert.deepEqual(calls.filter(c=>c.table==='players').map(c=>c.count),[100,11]);
 reader.sessionBooks.invalidate();
 await reader.overview();
 now+=11000;
 calls.length=0;
 await reader.sessionBooks({unpaid:true});
 assert.equal(calls.filter(c=>c.table==='attendance').length,2,'Expired attendance is re-read across all pages');
 assert(!calls.find(c=>c.table==='attendance').fields.includes('RSVP response notes'),'Standalone Books reads request billing fields only');
 // Sign-in can launch the balance display and roster at the same time.
 reader.sessionBooks.invalidate();
 calls.length=0;
 await Promise.all([reader.sessionBooks({unpaid:true}),reader.overview()]);
 assert.equal(calls.filter(c=>c.table==='attendance').length,4,'Concurrent displays share the initial attendance pages and the roster still independently verifies both pages');
 assert.equal(calls.filter(c=>c.table==='sessions').length,2,'Concurrent displays share the initial session read');
 // Let the balance request reach Airtable before the desk request even begins.
 async function balancesFirst(openingRoster){
  reader.sessionBooks.invalidate();calls.length=0;
  firstPageGate=Promise.withResolvers();
  const balances=reader.sessionBooks({unpaid:true,refresh:true,openingRoster});
  await Promise.resolve();
  assert(calls.some(c=>c.table==='attendance'));
  const roster=reader.overview();
  firstPageGate.resolve();firstPageGate=null;
  const result=await Promise.all([balances,roster]);
  return {result,attendance:calls.filter(c=>c.table==='attendance').length,sessions:calls.filter(c=>c.table==='sessions').length};
 }
 const separate=await balancesFirst(false),shared=await balancesFirst(true);
 assert.deepEqual(shared.result,separate.result);
 assert.deepEqual([separate.attendance,separate.sessions],[6,3]);
 assert.deepEqual([shared.attendance,shared.sessions],[4,2],'Two attendance pages and one session page are shared; the independent roster verification still runs');
 // A missing linked attendance row must still fail rather than cache partial data.
 tables.sessions[0].fields.Attendance.push(id(99999));
 await assert.rejects(()=>reader.overview(),/INCOMPLETE_AIRTABLE_READ/);
});
