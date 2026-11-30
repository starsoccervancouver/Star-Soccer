const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
// Build once in the test command, before parallel workers import shared assets.
const loaded=import('../private-attendance/cloudflare/production-worker.mjs');
const fid=n=>'fld'+String(n).padStart(14,'0');
test('using a pass in Books serializes with attendance and another owner request across both Coach Desk entries',async()=>{
 const {AttendanceCoordinator}=await loaded;
 const main='https://starsoccer.ca',legacy='https://attendance.starsoccer.ca';
 const worker=new AttendanceCoordinator({storage:{sql:{exec(){}},transactionSync(){}}},{COACH_MAIN_ORIGIN:main,COACH_ORIGIN:legacy});
 worker.handler=()=>{};
 const firstWrite=Promise.withResolvers(),entered=[];
 worker.handle=async request=>{
  entered.push(new URL(request.url).pathname);
  if(entered.length===1)await firstWrite.promise;
  return new Response();
 };
 const paths=[main+'/coachdesk/api/pass-visits/apply',legacy+'/workspace/api/attendance',legacy+'/workspace/api/pass-visits/apply'];
 const requests=paths.map(url=>worker.fetch(new Request(url,{method:'POST'})));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(entered,['/coachdesk/api/pass-visits/apply']);
 firstWrite.resolve();
 await Promise.all(requests);
 assert.deepEqual(entered,paths.map(url=>new URL(url).pathname));
});
test('a background balance check can finish during roster loading and writes retain their order',async()=>{
 const {AttendanceCoordinator}=await loaded;
 const storage={sql:{exec(){}},transactionSync(){}};
 const main='https://starsoccer.ca',legacy='https://attendance.starsoccer.ca';
 const worker=new AttendanceCoordinator({storage},{COACH_MAIN_ORIGIN:main,COACH_ORIGIN:legacy});
 worker.handler=()=>{}; // The first request still initializes the real worker exclusively.
 const releaseRoster=Promise.withResolvers(),releasePayment=Promise.withResolvers(),started=[];
 worker.handle=async request=>{
  const action=new URL(request.url).pathname.split('/').at(-1);started.push(action);
  if(action==='desk')await releaseRoster.promise;
  if(action==='booking-payment')await releasePayment.promise;
  return new Response();
 };
 const roster=worker.fetch(new Request(main+'/coachdesk/api/desk'));
 const balances=worker.fetch(new Request(main+'/coachdesk/api/session-books',{method:'POST',headers:{'X-Coach-Refresh':'unpaid'}}));
 const details=worker.fetch(new Request(main+'/coachdesk/api/session-books',{method:'POST',headers:{'X-Coach-Balance':'booking-rec00000000000001'}}));
 const history=worker.fetch(new Request(legacy+'/workspace/api/session-books',{method:'POST',headers:{'X-Coach-Books-View':'payments'}}));
 const payment=worker.fetch(new Request(main+'/coachdesk/api/booking-payment',{method:'POST'}));
 const nextSignIn=worker.fetch(new Request(legacy+'/workspace/api/bootstrap',{headers:{'X-Coach-Start':'balances-first'}}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,['desk','session-books','session-books','session-books']);
 assert.equal((await balances).status,200);
 assert.equal((await details).status,200);
 assert.equal((await history).status,200);
 releaseRoster.resolve();await roster;
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,['desk','session-books','session-books','session-books','booking-payment']);
 releasePayment.resolve();await Promise.all([payment,nextSignIn]);
 assert.equal(started.at(-1),'bootstrap');
});
test('a last-checked roster can be marked before revalidation finishes while attendance writes keep their order',async()=>{
 const {AttendanceCoordinator}=await loaded,main='https://starsoccer.ca/coachdesk',legacy='https://attendance.starsoccer.ca/workspace';
 const worker=new AttendanceCoordinator({storage:{sql:{exec(){}},transactionSync(){}}},{COACH_MAIN_ORIGIN:new URL(main).origin});
 worker.handler=()=>{};
 const roster=Promise.withResolvers(),mark=Promise.withResolvers(),started=[];
 worker.handle=async request=>{
  const operation=new URL(request.url).pathname.split('/').at(-1);started.push(operation);
  if(operation==='desk')await roster.promise;
  if(operation==='attendance'&&started.filter(op=>op==='attendance').length===1)await mark.promise;
  return new Response();
 };
 const read=worker.fetch(new Request(main+'/api/desk',{headers:{'X-Coach-Roster':'refresh'}}));
 const first=worker.fetch(new Request(legacy+'/api/attendance',{method:'POST'}));
 const second=worker.fetch(new Request(main+'/api/attendance',{method:'POST'}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,['desk','attendance']);
 mark.resolve();await Promise.all([first,second]);
 assert.deepEqual(started,['desk','attendance','attendance']);
 roster.resolve();await read;
});
test('payments can finish during an earlier Books refresh, and a queued sign-out still comes before the next payment',async()=>{
 const {AttendanceCoordinator}=await loaded,main='https://starsoccer.ca',legacy='https://attendance.starsoccer.ca/workspace/api/';
 const worker=new AttendanceCoordinator({storage:{sql:{exec(){}},transactionSync(){}}},{COACH_MAIN_ORIGIN:main});
 worker.handler=()=>{};
 const release=Promise.withResolvers(),first=Promise.withResolvers(),started=[];
 worker.handle=async(request,accepted)=>{
  const route=new URL(request.url).pathname.split('/').at(-1);
  if(accepted)await accepted();
  started.push(route);
  if(route==='session-books')await release.promise;
  if(route==='booking-payment'&&started.filter(s=>s===route).length===1)await first.promise;
  return new Response();
 };
 const post=(url,headers)=>worker.fetch(new Request(url,{method:'POST',headers}));
 const statement=post(main+'/coachdesk/api/session-books',{'X-Coach-Balance':'family-rec00000000000001'});
 const refresh=post(legacy+'session-books',{'X-Coach-Refresh':'unpaid'});
 const one=post(legacy+'booking-payment'),two=post(main+'/coachdesk/api/booking-payment');
 const logout=post(legacy+'logout'),three=post(legacy+'booking-payment');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,['session-books','session-books','booking-payment']);
 first.resolve();await Promise.all([one,two]);
 assert.deepEqual(started,['session-books','session-books','booking-payment','booking-payment']);
 release.resolve();await Promise.all([statement,refresh,logout,three]);
 assert.deepEqual(started.slice(-2),['logout','booking-payment']);
});
test('roster reloads and status checks can see accepted attendance before either Airtable write finishes',async()=>{
 const {AttendanceCoordinator}=await loaded;
 const main='https://starsoccer.ca/coachdesk/api/',legacy='https://attendance.starsoccer.ca/workspace/api/';
 const kept=[],accepted=[],writing=[],finished=[],first=Promise.withResolvers(),second=Promise.withResolvers();
 const worker=new AttendanceCoordinator({storage:{sql:{exec(){}},transactionSync(){}},waitUntil:job=>kept.push(job)},{COACH_MAIN_ORIGIN:'https://starsoccer.ca'});
 worker.handler=()=>{};
 worker.handle=async(request,onAccepted)=>{
  const path=new URL(request.url).pathname;
  if(path.endsWith('/attendance')){
   const id=accepted.length+1;accepted.push(id);
   await onAccepted();writing.push(id);
   await (id===1?first:second).promise;finished.push(id);
  }
  return Response.json({accepted,writing,finished});
 };
 const post={method:'POST'},cached={headers:{'X-Coach-Roster':'last-checked','X-Coach-Desk':'full'}};
 const saves=[worker.fetch(new Request(main+'attendance',post)),worker.fetch(new Request(legacy+'attendance',post))];
 const nav=worker.fetch(new Request(main+'session',post));
 const live={accepted:[1,2],writing:[1],finished:[]};
 assert.deepEqual(await (await worker.fetch(new Request(legacy+'bootstrap',cached))).json(),live);
 assert.deepEqual(await (await worker.fetch(new Request(main+'desk',cached))).json(),live);
 assert.deepEqual(await (await worker.fetch(new Request(main+'attendance/status',post))).json(),live);
 assert.equal(kept.length,2,'the original requests finish even if both callers leave');
 const logout=worker.fetch(new Request(main+'logout',post));
 let reopened=false;
 const afterLogout=worker.fetch(new Request(main+'bootstrap',cached)).then(response=>{reopened=true;return response.json();});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(reopened,false,'a cached read must wait for an earlier sign-out');
 first.resolve();await saves[0];second.resolve();
 await Promise.all([...saves,nav,logout,...kept]);
 assert.deepEqual(await afterLogout,{accepted:[1,2],writing:[1,2],finished:[1,2]});
});
test('reopening sees all accepted payments while ledger writes remain in order',async()=>{
 const {AttendanceCoordinator}=await loaded,origin='https://starsoccer.ca',kept=[];
 const worker=new AttendanceCoordinator({storage:{sql:{exec(){}},transactionSync(){}},waitUntil:p=>kept.push(p)},{COACH_MAIN_ORIGIN:origin});
 worker.handler=()=>{};
 const release=[Promise.withResolvers(),Promise.withResolvers()],accepted=[],writing=[];
 worker.handle=async(request,onAccepted)=>{
  if(onAccepted){
   const i=accepted.length;accepted.push(i);
   await onAccepted();writing.push(i);await release[i].promise;
  }
  return Response.json({accepted,writing});
 };
 const payment=()=>worker.fetch(new Request(origin+'/coachdesk/api/booking-payment',{method:'POST'}));
 const first=payment(),second=payment();
 const open=()=>worker.fetch(new Request(origin+'/coachdesk/api/bootstrap',{headers:{'X-Coach-Start':'balances-first','X-Coach-Overview':'unpaid','X-Coach-Desk':'full'}}));
 const snapshot=await (await open()).json();
 assert.deepEqual(snapshot,{accepted:[0,1],writing:[0]});
 assert.deepEqual(await (await open()).json(),snapshot);
 assert.equal(kept.length,2);
 release[0].resolve();await first;release[1].resolve();await second;
 assert.deepEqual(writing,[0,1]);
});
test('production Worker remains closed without the complete approved configuration',async()=>{const {default:worker}=await loaded;let touched=false;const r=await worker.fetch(new Request('https://attendance.starsoccer.ca/respond'),{ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',ATTENDANCE_COORDINATOR:{idFromName(){touched=true;}}});assert.equal(r.status,503);assert.equal(touched,false);assert.equal((await r.json()).draftOnly,true);});
function coordinatorFixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());const sql={exec(query,...args){let rows=[],written=0;if(!args.length&&query.includes(';'))db.exec(query);else{const stmt=db.prepare(query);if(stmt.columns().length)rows=stmt.all(...args);else written=Number(stmt.run(...args).changes);}return {toArray:()=>rows,rowsWritten:written};}};
 const storage={sql,get:async()=>undefined,transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const config={baseId:'app00000000000000',tables:Object.fromEntries(['attendance','enrollments','sessions','players','families','bookings','registrations'].map((k,i)=>[k,'tbl'+String(i).padStart(14,'0')])),rsvpFields:{rsvpStatus:fid(1),rsvpUpdatedAt:fid(2),rsvpNotes:fid(3),player:fid(4),session:fid(5)},preferenceFields:{player:fid(6),family:fid(7),preference:fid(8),updatedAt:fid(9)},exclusiveWriter:true,handoffEvidence:'fictional test fixture only'};
 return {storage,config,db};
}
test('adding a parent from either Coach Desk entry updates only the missing Airtable name and survives retries',async t=>{
 const [{AttendanceCoordinator},{createCoachStore,OWNER_EMAIL},{createCoachAuth}]=await Promise.all([
  loaded,import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-auth.mjs')
 ]);
 const {storage,config}=coordinatorFixture(t),legacy='https://attendance.starsoccer.ca/workspace',main='https://starsoccer.ca/coachdesk';
 const familyId='rec00000000000001',playerId='rec00000000000002',name='Émilie O’Connor',field='Guardian name',changes=[];
 const record={id:familyId,fields:{Family:'Fictional family',Players:[playerId],Notes:'Prior note'}};
 const originalFetch=globalThis.fetch;
 let loseWriteResponse=true,reviewCandidates=false;
 globalThis.fetch=async(url,options)=>{
  const target=new URL(url),family=target.pathname.endsWith('/'+config.tables.families);
  assert.equal(target.hostname,'api.airtable.com');
  if(reviewCandidates&&target.pathname.endsWith('/'+config.tables.players)){
   const filter=target.searchParams.get('filterByFormula');
   const players=[{id:'rec00000000000003',fields:{Player:'Unlinked'}},{id:playerId,fields:{Player:'Linked sibling',Family:[familyId]}}];
   return Response.json({records:players.filter(row=>filter?.includes(row.id))});
  }
  if(options.method==='PATCH'){
   assert(family);
   const patch=JSON.parse(options.body);
   assert.deepEqual(patch,{records:[{id:familyId,fields:{[field]:name}}]});
   Object.assign(record.fields,patch.records[0].fields);changes.push(patch);
   if(loseWriteResponse){loseWriteResponse=false;throw Error('Simulated lost response after save');}
  }
  return Response.json({records:family?[record]:[]});
 };
 t.after(()=>{globalThis.fetch=originalFetch;});
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:JSON.stringify(config),
  COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',COACH_MAIN_SIGNIN_READY:'true'};
 const ledger=new AttendanceCoordinator({storage:coordinatorFixture(t).storage},env);
 env.ATTENDANCE_COORDINATOR={idFromName:n=>n,get(n){
  assert.equal(n,'private-gmail-ledger-v1');
  return {fetch:(url,opts)=>ledger.fetch(new Request(url,opts))};
 }};
 const workspace=new AttendanceCoordinator({storage},env);
 await workspace.fetch(new Request(legacy+'/api/families'));
 const coaches=createCoachStore({store:workspace.store}),auth=createCoachAuth({store:workspace.store,coaches}),owner=coaches.actor(OWNER_EMAIL);
 function session(role){
  const address=role==='owner'?OWNER_EMAIL:role+'@example.test';
  if(role!=='owner')coaches.saveUser(owner,{email:address,name:role,role});
  return auth.createVerifiedSession(address);
 }
 const superAdmin=session('super_admin'),ownerSession=session('owner');
 const post=(base,session,input,csrf=session.csrf)=>workspace.fetch(new Request(base+'/api/family-parent-name',{method:'POST',
  headers:{origin:new URL(base).origin,'content-type':'application/json',cookie:'__Host-ss_staff='+session.token,'x-csrf-token':csrf},
  body:JSON.stringify(input)}));
 const directory=async()=>{const response=await workspace.fetch(new Request(main+'/api/families',{headers:{
  cookie:'__Host-ss_staff='+ownerSession.token,'X-Coach-Family-View':'names'
 }}));assert.equal(response.status,200);return response.json();};
 const initial=await directory();assert.equal(initial.canAddParentName,true);assert.equal(initial.families[0].needsParentName,true);
 const input={familyId,guardianName:'  '+name.normalize('NFD')+'  '};
 for(const role of ['coach','admin'])assert.equal((await post(main,session(role),input)).status,403);
 assert.equal((await post(main,ownerSession,input,'different')).status,403);
 for(const invalid of [{familyId,guardianName:'\nName'},{familyId,guardianName:'  '},{familyId,guardianName:'A'.repeat(121)},
  {...input,playerId},{...input,separateFamily:true},{...input,existingFamilyId:familyId},{...input,email:'x@example.test'}]){
  assert.equal((await post(main,ownerSession,invalid)).status,400);
 }
 coaches.removePlayerProfile(owner,playerId,{name:'Fictional'});
 assert.equal((await post(main,ownerSession,{playerId,guardianName:name})).status,404);
 assert.equal(changes.length,0);
 assert.equal((await post(main,superAdmin,input)).status,503);
 const [retry,racing]=await Promise.all([post(legacy,superAdmin,input),post(main,ownerSession,{familyId,guardianName:'Another name'})]);
 assert.equal(retry.status,200);assert.deepEqual(await retry.json(),{family:{id:familyId,name}});
 assert.equal(racing.status,409);assert.equal((await racing.json()).error,'FAMILY_PARENT_NAME_CHANGED');
 assert.equal(changes.length,1);assert.deepEqual(record.fields,{Family:'Fictional family',Players:[playerId],Notes:'Prior note',[field]:name});
 assert.equal((await directory()).families.find(f=>f.id===familyId).name,name);
 reviewCandidates=true;
 const choose=await post(main,ownerSession,{playerId:'rec00000000000003',guardianName:name});
 assert.equal(choose.status,409);
 const choice=await choose.json();
 assert.equal(choice.error,'PARENT_FAMILY_CHOICE_REQUIRED');
 assert.deepEqual(choice.candidates,[{id:familyId,name,players:['Linked sibling']}]);
 assert.equal(changes.length,1);
});
test('linking a player to an existing family updates both Coach Desk entries and survives an uncertain Airtable write',async t=>{
 // Advance the fixture clock between Airtable calls so the production rate limiter never needs a real delay.
 let clock=Date.now();t.mock.method(Date,'now',()=>clock+=300);
 const [{AttendanceCoordinator},{createCoachStore,OWNER_EMAIL},{createCoachAuth}]=await Promise.all([
  loaded,import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-auth.mjs')
 ]);
 const {storage,config}=coordinatorFixture(t),main='https://starsoccer.ca/coachdesk',legacy='https://attendance.starsoccer.ca/workspace';
 const rid=n=>'rec'+String(n).padStart(14,'0');
 const [player,sibling,otherPlayer,inactive,removed,stale,unlinkedRace,first,second]=[1,2,3,4,5,6,7,10,11].map(rid);
 const competing={playerId:otherPlayer,familyId:second},input={playerId:player,familyId:first};
 const families=[
  {id:first,fields:{'Guardian name':'Alex Quinn',Players:[sibling],Email:'first@example.test'}},
  {id:second,fields:{'Guardian name':'Alex Quinn',Players:[stale],Email:'second@example.test'}}
 ];
 const players=[
  {id:player,fields:{Player:'Alex',Notes:'Keep existing notes'}},
  {id:sibling,fields:{Player:'Robin',Family:[first]}},
  {id:otherPlayer,fields:{Player:'Alex'}},
  {id:inactive,fields:{Player:'Inactive player','Player status':'Inactive'}},
  {id:removed,fields:{Player:'Hidden player'}},
  {id:stale,fields:{Player:'Stale reverse link'}},
  {id:unlinkedRace,fields:{Player:'Race fixture'}}
 ];
 config.tables.payments='tbl00000000000030';config.tables.allocations='tbl00000000000031';
 const tables={families,players,bookings:[],payments:[],allocations:[],sessions:[],attendance:[],enrollments:[],registrations:[]};
 const fieldOf=(table,id,key)=>tables[table].find(row=>row.id===id)?.fields[key];
 function applied(allocation){
  const paymentRef=fieldOf('payments',allocation.fields.Payment[0],'Family reference');
  const bookingRef=fieldOf('bookings',allocation.fields.Booking[0],'Family reference');
  return paymentRef&&paymentRef===bookingRef&&allocation.fields['Review status']==='Verified allocation'?allocation.fields['Amount CAD']:0;
 }
 function ledgerFields(table,{id,fields}){
  if(table==='allocations')return {...fields,'Applied CAD':applied({fields})};
  if(table==='bookings'){
   const total=tables.allocations.filter(row=>row.fields.Booking.includes(id)).reduce((sum,row)=>sum+applied(row),0);
   return {...fields,'Verified applied CAD':total,'Balance CAD':fields['Charge CAD']-total,'Due now CAD':fields['Charge CAD']-total};
  }
  if(table==='families')return {...fields,'Unverified payment claims CAD':0,
   'Verified family receipts CAD':tables.payments.filter(row=>row.fields.Family?.includes(id)).reduce((sum,row)=>sum+row.fields['Amount CAD'],0),
   'Verified applied CAD':tables.allocations.filter(row=>fieldOf('bookings',row.fields.Booking[0],'Family')?.includes(id)).reduce((sum,row)=>sum+applied(row),0)};
  return fields;
 }
 const writes=[],reads=[],originalFetch=globalThis.fetch;
 let loseWriteResponse=true,holdReciprocalLink=false,holdPreviousFamily=false,loseFinancialWrite=false;
 globalThis.fetch=async(url,options)=>{
  const target=new URL(url),tableId=decodeURIComponent(target.pathname.split('/').at(-1));
  const table=Object.keys(config.tables).find(key=>config.tables[key]===tableId);
  assert.equal(target.hostname,'api.airtable.com');
  assert.ok(tables[table],'Unexpected table '+tableId);
  if(options.method==='PATCH'){
   const patch=JSON.parse(options.body);
   assert.ok(['players','bookings','payments','enrollments'].includes(table),'Transfers only write the family on existing records');
   assert.deepEqual(Object.keys(patch),['records']);assert.ok(patch.records.length>0&&patch.records.length<=10);
   const saved=[];
   for(const changed of patch.records){
    assert.ok(changed.id);
    assert.ok(Object.keys(changed.fields).every(key=>key==='Family'||key==='Family reference'),'All original financial evidence is preserved');
    assert.ok(Array.isArray(changed.fields.Family) && changed.fields.Family.length<=1);
    const row=tables[table].find(r=>r.id===changed.id),family=families.find(r=>r.id===changed.fields.Family[0]);
    const reverse={players:'Players',bookings:'Bookings',payments:'Payments',enrollments:'Recurring Enrollments'}[table];
    assert.ok(!changed.fields.Family.length||family,'Destination is an existing family');
    const previous=families.find(r=>r.id===row.fields.Family?.[0]);
    if(previous&&!holdPreviousFamily)previous.fields[reverse]=(previous.fields[reverse]||[]).filter(id=>id!==row.id);
    Object.assign(row.fields,changed.fields);if(!family)delete row.fields.Family;
    writes.push(changed);
    // Airtable maintains the reciprocal linked-record field. Hold it back once to exercise confirmation.
    if(family&&!holdReciprocalLink)(family.fields[reverse]??=[]).push(row.id);
    if(loseWriteResponse){loseWriteResponse=false;throw Error('Response lost after Airtable committed');}
    if(loseFinancialWrite&&table!=='players'){loseFinancialWrite=false;throw Error('Response lost after updating the family on a financial record');}
    saved.push({id:row.id,fields:ledgerFields(table,row)});
   }
   return Response.json({records:saved});
  }
  assert.equal(options.method||'GET','GET');
  reads.push(table);
  const formula=target.searchParams.get('filterByFormula'),fields=target.searchParams.getAll('fields[]');
  const records=tables[table].filter(row=>
   !formula || formula.includes(row.id) || formula.includes('NOT({Family})')&&!row.fields.Family?.length);
  return Response.json({records:records.map(row=>({id:row.id,fields:Object.fromEntries(Object.entries(ledgerFields(table,row)).filter(([key])=>!fields.length||fields.includes(key)))}))});
 };
 t.after(()=>{globalThis.fetch=originalFetch;});
 const env={ATTENDANCE_MODE:'live',OWNER_APPROVED:'true',LIVE_EMAIL_SENDS:'false',LIVE_AIRTABLE_WRITES:'true',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:JSON.stringify(config),
  COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',COACH_MAIN_SIGNIN_READY:'true'};
 const ledgerStorage=coordinatorFixture(t).storage;
 let ledger=new AttendanceCoordinator({storage:ledgerStorage},env);
 env.ATTENDANCE_COORDINATOR={idFromName:n=>n,get(n){
  assert.equal(n,'private-gmail-ledger-v1');
  return {fetch:(url,options)=>ledger.fetch(new Request(url,options))};
 }};
 const workspace=new AttendanceCoordinator({storage},env);
 await workspace.fetch(new Request(main+'/api/bootstrap'));
 const coaches=createCoachStore({store:workspace.store}),auth=createCoachAuth({store:workspace.store,coaches});
 const owner=coaches.actor(OWNER_EMAIL),ownerSession=auth.createVerifiedSession(OWNER_EMAIL);
 function session(role){
  const email=role+'@example.test';
  coaches.saveUser(owner,{email,name:role,role});return auth.createVerifiedSession(email);
 }
 const superAdmin=session('super_admin');
 const post=(base,ticket,value,csrf=ticket.csrf)=>workspace.fetch(new Request(base+'/api/families/link-player',{method:'POST',
  headers:{origin:new URL(base).origin,'content-type':'application/json',cookie:'__Host-ss_staff='+ticket.token,'x-csrf-token':csrf},
  body:JSON.stringify(value)}));
 async function get(base,path,extra={}){
  const response=await workspace.fetch(new Request(base+'/api/'+path,{headers:{cookie:'__Host-ss_staff='+ownerSession.token,...extra}}));
  assert.equal(response.status,200);return response.json();
 }
 const restrictedSessions=['coach','admin'].map(session);
 for(const ticket of restrictedSessions){
  assert.equal((await post(main,ticket,input)).status,403);
  const options=await workspace.fetch(new Request(main+'/api/families/link-options',{headers:{cookie:'__Host-ss_staff='+ticket.token}}));
  assert.equal(options.status,403);
 }
 assert.equal((await post(main,ownerSession,input,'wrong')).status,403);
 for(const invalid of [{playerId:player},{...input,guardianName:'Another guardian'},{...input,playerId:'invalid'}]){
  assert.equal((await post(legacy,ownerSession,invalid)).status,400);
 }
 coaches.removePlayerProfile(owner,removed,{name:'Hidden player'});
 assert.equal((await post(main,superAdmin,{...input,playerId:removed})).status,404);
 assert.equal(reads.length,0);
 assert.equal((await post(main,ownerSession,{...input,playerId:rid(404)})).status,404);
 assert.equal((await post(main,ownerSession,{...input,familyId:rid(404)})).status,404);
 assert.equal((await post(main,ownerSession,{...input,playerId:inactive})).status,404);
 assert.equal((await post(main,ownerSession,{...input,playerId:stale})).status,409);
 assert.deepEqual(writes,[]);
 const options=(await get(main,'families/link-options')).families;
 assert.deepEqual(options.map(row=>row.id).sort(),[first,second]);
 assert.ok(options.every(row=>row.name==='Alex Quinn'));
 assert.ok(options[0].hint&&options[1].hint&&options[0].hint!==options[1].hint,'Same-name families can be distinguished before linking');
 const names={'X-Coach-Family-View':'names'};
 assert.ok((await get(main,'families',names)).families.some(row=>row.id===player&&row.unlinkedPlayer));
 assert.deepEqual((await get(legacy,'families')).families.find(row=>row.id===first).playerIds,[sibling]);
 assert.equal((await post(main,superAdmin,input)).status,503);
 const [retry,racing]=await Promise.all([post(legacy,superAdmin,input),post(main,ownerSession,{...input,familyId:second})]);
 assert.equal(retry.status,200);assert.deepEqual(await retry.json(),input);
 assert.equal(racing.status,409);
 assert.deepEqual(writes,[{id:player,fields:{Family:[first]}}]);
 assert.deepEqual(players[0].fields,{Player:'Alex',Notes:'Keep existing notes',Family:[first]});
 assert.deepEqual(families[0].fields,{'Guardian name':'Alex Quinn',Players:[sibling,player],Email:'first@example.test'});
 assert.equal((await get(legacy,'families',names)).families.some(row=>row.id===player),false);
 assert.deepEqual((await get(main,'families')).families.find(row=>row.id===first).playerIds,[sibling,player]);
 assert.equal((await get(main,'registered-players')).players.find(row=>row.id===player).familyId,first);
 holdReciprocalLink=true;
 const uncertain=await post(legacy,ownerSession,competing);
 assert.ok(!uncertain.ok,'A one-sided link must not be reported as saved');
 assert.equal(writes.length,2);
 families[1].fields.Players.push(otherPlayer);
 assert.deepEqual(await (await post(main,ownerSession,competing)).json(),competing);
 assert.equal(writes.length,2,'A confirmed retry does not write again');
 holdReciprocalLink=false;
 const attempts=await Promise.all([post(main,ownerSession,{playerId:unlinkedRace,familyId:first}),post(legacy,superAdmin,{playerId:unlinkedRace,familyId:second})]);
 assert.deepEqual(attempts.map(response=>response.status).sort(),[200,409]);
 const winner=await attempts.find(response=>response.ok).json();
 assert.deepEqual(writes.slice(2),[{id:unlinkedRace,fields:{Family:[winner.familyId]}}],'Competing requests produce one Airtable write');

 await t.test('move and undo update family membership with exact IDs and preserve unrelated records',async()=>{
  const move={playerId:player,expectedFamilyId:first,familyId:second};
  const unlink={playerId:player,expectedFamilyId:second,familyId:null};
  const staleRemoval={...unlink,expectedFamilyId:first};
  const count=writes.length;
  const source=families.find(row=>row.id===first),destination=families.find(row=>row.id===second);
  const sourceSiblings=source.fields.Players.filter(id=>id!==player),destinationSiblings=[...destination.fields.Players];
  for(const ticket of restrictedSessions){
   for(const command of [move,unlink])assert.equal((await post(legacy,ticket,command)).status,403);
  }
  assert.equal((await post(main,ownerSession,move,'wrong')).status,403);
  for(const invalid of [{playerId:player,familyId:null},{...unlink,expectedFamilyId:null},{...move,expectedFamilyId:'not-an-id'},
   {...move,familyId:first},{...move,familyId:'invalid'},{playerId:player,expectedFamilyId:first}]){
   assert.equal((await post(main,ownerSession,invalid)).status,400);
  }
  assert.equal((await post(main,ownerSession,{...move,expectedFamilyId:rid(404)})).status,404);
  assert.equal((await post(main,ownerSession,{...move,familyId:rid(404)})).status,404);
  assert.equal((await post(main,ownerSession,{...move,playerId:removed})).status,404);
  assert.equal((await post(main,ownerSession,unlink)).status,409,'A different source cannot unlink the player');
  assert.equal(writes.length,count);

  async function assertMembership(expected){
   const cards=(await get(legacy,'families')).families;
   assert.deepEqual(cards.find(row=>row.id===first).playerIds.filter(id=>id!==player),sourceSiblings);
   assert.equal(cards.find(row=>row.id===first).playerIds.includes(player),expected===first);
   assert.equal(cards.find(row=>row.id===second).playerIds.includes(player),expected===second);
   assert.equal((await get(main,'families',names)).families.some(row=>row.id===player&&row.unlinkedPlayer),expected===null);
   assert.equal((await get(main,'registered-players')).players.find(row=>row.id===player).familyId,expected);
  }
  await assertMembership(first);
  const moved=await post(legacy,superAdmin,move);
  assert.equal(moved.status,200);assert.deepEqual(await moved.json(),{playerId:player,familyId:second});
  await assertMembership(second);
  assert.deepEqual(destination.fields.Players,[...destinationSiblings,player]);
  assert.equal((await post(main,ownerSession,staleRemoval)).status,409);
  assert.equal((await post(main,ownerSession,move)).status,200);
  assert.equal(writes.length,count+1);
  const moveAudit=coaches.audit(owner).filter(row=>row.target===player&&row.action==='player-moved-to-family');
  assert.equal(moveAudit.length,1);assert.deepEqual(JSON.parse(moveAudit[0].detail),{previousFamilyId:first,familyId:second});

  holdPreviousFamily=true;
  const uncertain=await post(main,ownerSession,unlink);
  assert.equal(uncertain.status,503,'Unlink is unconfirmed while the previous family still claims the player');
  assert.notEqual((await post(legacy,superAdmin,unlink)).status,200);
  destination.fields.Players=destination.fields.Players.filter(id=>id!==player);
  holdPreviousFamily=false;
  const retried=await post(legacy,superAdmin,unlink);
  assert.equal(retried.status,200);assert.deepEqual(await retried.json(),{playerId:player,familyId:null});
  assert.equal(writes.length,count+2);
  await assertMembership(null);
  assert.deepEqual(source.fields.Players,sourceSiblings);assert.deepEqual(destination.fields.Players,destinationSiblings);
  assert.equal(players[0].fields.Notes,'Keep existing notes');
  assert.deepEqual(writes.slice(count).map(row=>[row.id,row.fields.Family]),[[player,[second]],[player,[]]]);

  assert.equal((await post(main,ownerSession,input)).status,200,'An unlinked profile can be linked again');
  const race=await Promise.all([post(legacy,superAdmin,move),post(main,ownerSession,staleRemoval)]);
  assert.deepEqual(race.map(response=>response.status).sort(),[200,409],'Two corrections from the same old family cannot both write');
  const latest=await race.find(response=>response.ok).json();
  assert.equal(writes.length,count+4);
  await assertMembership(latest.familyId);
  if(!latest.familyId)assert.equal((await post(main,ownerSession,input)).status,200);
  const oldFamilyId=latest.familyId||first;
  const removedLink=await post(legacy,superAdmin,{playerId:player,expectedFamilyId:oldFamilyId,familyId:null});
  assert.equal(removedLink.status,200);assert.deepEqual(await removedLink.json(),{playerId:player,familyId:null});
  assert.ok(coaches.audit(owner).some(row=>row.target===player&&row.action==='player-unlinked-from-family'&&
   JSON.parse(row.detail).previousFamilyId===oldFamilyId&&JSON.parse(row.detail).familyId===null));
  await assertMembership(null);
 });
 await t.test('financial move transfers verified player records, resumes after restart, and refreshes Books and family history',async()=>{
  const [child,brother,existingChild,oldFamily,newFamily,firstBooking,secondBooking,siblingBooking,receipt,siblingReceipt,split1,split2,siblingSplit,enrollment]=
   [100,101,102,110,111,120,121,122,130,131,140,141,142,150].map(rid);
  const sourceRef='Quinn household',destinationRef='Liu household';
  families.push({id:oldFamily,fields:{Family:sourceRef,'Guardian name':'Dr. Quinn',Players:[child,brother],Bookings:[firstBooking,secondBooking,siblingBooking],
   Payments:[receipt,siblingReceipt],'Recurring Enrollments':[enrollment]}},{id:newFamily,fields:{Family:destinationRef,'Guardian name':'Sam Liu',Players:[existingChild]}});
  players.push({id:child,fields:{Player:'Avery',Family:[oldFamily],'Family reference':sourceRef,Bookings:[firstBooking,secondBooking],'Recurring Enrollments':[enrollment]}},
   {id:brother,fields:{Player:'Blair',Family:[oldFamily],Bookings:[siblingBooking]}},{id:existingChild,fields:{Player:'Sam',Family:[newFamily],'Family reference':destinationRef}});
  const newBooking=(id,person,charge,paid,allocation,reference)=>({id,fields:{Family:[oldFamily],'Family reference':sourceRef,Player:[person],
   'Booking reference':reference,'Booking status':'Completed','Booking type':'Drop-in','Billing basis':'Historical',
   'Covered dates':'2025-10-10','Start date':'2025-10-10','Charge review':'Agreed','Charge CAD':charge,'Attendance-adjusted charge CAD':charge,
   'Verified applied CAD':paid,'Due now CAD':charge-paid,'Balance CAD':charge-paid,'Unresolved price count':0,'Payment Allocations':[allocation]}});
  tables.bookings.push(newBooking(firstBooking,child,40,15,split1,'XFER-1'),newBooking(secondBooking,child,30,10,split2,'XFER-2'),
   newBooking(siblingBooking,brother,10,10,siblingSplit,'SIB-1'));
  const newReceipt=(id,total,allocs,reference)=>({id,fields:{Family:[oldFamily],'Family reference':sourceRef,'Payment reference':reference,'Payment date':'2025-10-12',
   Verification:'Verified',Direction:'Incoming',Method:'E-transfer','Amount CAD':total,'Training portion CAD':total,'Thank-you gift CAD':0,
   'Payer name':'Actual paying guardian','Evidence reference':'Fictional receipt evidence','Payment Allocations':allocs}});
  tables.payments.push(newReceipt(receipt,25,[split1,split2],'RCPT-XFER'),newReceipt(siblingReceipt,10,[siblingSplit],'RCPT-SIB'));
  const newAllocation=(id,payment,booking,amount)=>({id,fields:{Payment:[payment],Booking:[booking],'Amount CAD':amount,'Applied CAD':amount,'Review status':'Verified allocation'}});
  tables.allocations.push(newAllocation(split1,receipt,firstBooking,15),newAllocation(split2,receipt,secondBooking,10),newAllocation(siblingSplit,siblingReceipt,siblingBooking,10));
  tables.enrollments.push({id:enrollment,fields:{Enrollment:'Avery weekly',Family:[oldFamily],Player:[child],'Enrollment status':'Active','Agreed per-session CAD':25}});
  const transfer={playerId:child,expectedFamilyId:oldFamily,familyId:newFamily,transferFinances:true};
  const baseline=structuredClone(tables),priorWrites=writes.length;
  const readAccount=async(path,familyId)=>{
   const statement=path==='session-books';
   const res=await workspace.fetch(new Request(main+'/api/'+path,{method:'POST',headers:{origin:new URL(main).origin,'content-type':'application/json',
    cookie:'__Host-ss_staff='+ownerSession.token,'x-csrf-token':ownerSession.csrf,...(statement?{'X-Coach-Balance':'family-'+familyId}:{})},
    body:JSON.stringify(statement?{view:'statement'}:{familyId})}));
   assert.equal(res.status,200);return res.json();
  };
  for(const ticket of restrictedSessions)assert.equal((await post(main,ticket,transfer)).status,403);
  const before=await readAccount('session-books',oldFamily);
  assert.deepEqual(before.rows.filter(row=>row.playerId===child).map(row=>row.amountDue).sort((a,b)=>a-b),[20,25]);
  assert.deepEqual(before.receipts.find(row=>row.id===receipt).allocations.map(row=>[row.bookingId,row.amount]),[[firstBooking,15],[secondBooking,10]]);

  const sibling=tables.bookings.find(row=>row.id===siblingBooking),cross=tables.allocations.find(row=>row.id===split2);
  cross.fields.Booking=[siblingBooking];sibling.fields['Payment Allocations'].push(split2);
  tables.bookings.find(row=>row.id===secondBooking).fields['Payment Allocations']=[];
  const review=await post(main,ownerSession,transfer),problem=await review.json();
  assert.equal(review.status,409);assert.equal(problem.error,'FAMILY_TRANSFER_REVIEW');
  assert.ok(problem.issues.some(issue=>issue.id===receipt&&issue.reference==='RCPT-XFER'&&issue.amount===25&&issue.reason));
  assert.equal(writes.length,priorWrites,'A shared receipt stops the whole change before any PATCH');
  cross.fields.Booking=[secondBooking];sibling.fields['Payment Allocations']=[siblingSplit];
  tables.bookings.find(row=>row.id===secondBooking).fields['Payment Allocations']=[split2];

  loseFinancialWrite=true;
  const interrupted=await post(main,ownerSession,transfer);
  assert.equal(interrupted.status,503);assert.equal((await interrupted.json()).error,'FAMILY_TRANSFER_PENDING');
  assert.equal(writes.length,priorWrites+1,'An acknowledgement was lost after one Airtable record changed');
  assert.deepEqual(players.find(row=>row.id===child).fields.Family,[oldFamily],'Membership changes only after the financial move is confirmed');
  ledger=new AttendanceCoordinator({storage:ledgerStorage},env);
  const differentChange=await post(legacy,superAdmin,{playerId:child,expectedFamilyId:oldFamily,familyId:null});
  assert.equal(differentChange.status,409,'Another edit cannot detach the player while a transfer is unfinished');
  assert.equal((await differentChange.json()).error,'FAMILY_TRANSFER_IN_PROGRESS');
  assert.equal(writes.length,priorWrites+1);
  const resumed=await post(legacy,superAdmin,transfer),completed=await resumed.json();
  assert.equal(resumed.status,200);assert.equal(completed.playerId,child);assert.equal(completed.familyId,newFamily);
  assert.equal(completed.transferred.bookings,2);assert.equal(completed.transferred.payments,1);
  assert.deepEqual(writes.slice(priorWrites).map(change=>change.id).sort(),[child,firstBooking,secondBooking,receipt,enrollment].sort(),
   'An interrupted transfer resumes without reassigning another player or writing any financial record twice');
  for(const [table,ids] of [['bookings',[firstBooking,secondBooking]],['payments',[receipt]],['enrollments',[enrollment]],['players',[child]]]){
   for(const id of ids){
    const old=baseline[table].find(row=>row.id===id),fresh=tables[table].find(row=>row.id===id);
    const changes={Family:[newFamily],...(table==='enrollments'?{}:{'Family reference':destinationRef})};
    assert.deepEqual(fresh.fields,{...old.fields,...changes});
   }
  }
  for(const [table,id] of [['bookings',siblingBooking],['payments',siblingReceipt],['players',brother]]){
   assert.deepEqual(tables[table].find(row=>row.id===id),baseline[table].find(row=>row.id===id));
  }
  assert.deepEqual(tables.allocations,baseline.allocations);
  const [oldBooks,newBooks,oldRecord,newRecord]=await Promise.all([readAccount('session-books',oldFamily),readAccount('session-books',newFamily),
   readAccount('family',oldFamily),readAccount('family',newFamily)]);
  assert.deepEqual(oldBooks.rows.filter(row=>row.bookingId).map(row=>row.bookingId),[siblingBooking]);
  assert.deepEqual(oldBooks.receipts.map(row=>row.id),[siblingReceipt]);
  assert.deepEqual(newBooks.rows.filter(row=>row.playerId===child).map(row=>[row.bookingId,row.amountPaid,row.amountDue]).sort(),[[firstBooking,15,25],[secondBooking,10,20]]);
  assert.deepEqual(newBooks.receipts.map(row=>[row.id,row.amount,row.date,row.method]),[[receipt,25,'2025-10-12','E-transfer']]);
  assert.deepEqual(newBooks.receipts[0].allocations.map(row=>[row.bookingId,row.amount]),[[firstBooking,15],[secondBooking,10]]);
  assert.deepEqual(oldRecord.family.bookings.map(row=>row.reference),['SIB-1']);assert.deepEqual(oldRecord.family.payments.map(row=>row.reference),['RCPT-SIB']);
  assert.deepEqual(newRecord.family.bookings.map(row=>row.reference).sort(),['XFER-1','XFER-2']);assert.deepEqual(newRecord.family.payments.map(row=>row.reference),['RCPT-XFER']);
  const currentWrites=writes.length;
  const replay=await post(main,ownerSession,transfer);assert.equal(replay.status,200);
  assert.deepEqual((await replay.json()).transferred,completed.transferred);
  assert.equal(writes.length,currentWrites,'A completed transfer can be checked without duplicate work');
  const reversed=await post(legacy,superAdmin,{playerId:child,expectedFamilyId:newFamily,familyId:oldFamily});
  assert.equal(reversed.status,200);
  assert.deepEqual(await reversed.json(),{playerId:child,familyId:oldFamily},'Older clients receive the original response shape');
  assert.ok([firstBooking,secondBooking].every(id=>fieldOf('bookings',id,'Family')[0]===oldFamily));
  assert.deepEqual(fieldOf('payments',receipt,'Family'),[oldFamily]);
  const beforeUnlink=writes.length;
  assert.equal((await post(main,ownerSession,{playerId:child,expectedFamilyId:oldFamily,familyId:null})).status,200);
  assert.deepEqual(writes.slice(beforeUnlink).map(row=>row.id),[child],'Unlinking preserves the last known ownership of bookings and payments');

  const historicalBooking=rid(151);
  tables.bookings.push({id:historicalBooking,fields:{Family:[oldFamily],Player:[existingChild],'Booking reference':'Historical family assignment'}});
  families.find(row=>row.id===oldFamily).fields.Bookings.push(historicalBooking);
  players.find(row=>row.id===existingChild).fields.Bookings=[historicalBooking];
  const noOp=await post(main,ownerSession,{playerId:existingChild,expectedFamilyId:oldFamily,familyId:newFamily});
  assert.equal(noOp.status,200);assert.deepEqual(fieldOf('bookings',historicalBooking,'Family'),[oldFamily]);
  assert.equal(writes.length,beforeUnlink+1,'Replaying a family move that predates financial transfers does not migrate historical records');
 });
});
test('both Coach Desk entries retain Saving until the Airtable row is read back',async t=>{
 const [{AttendanceCoordinator},{createCoachStore,OWNER_EMAIL},{createCoachAuth},{createRosterSnapshotStore}]=await Promise.all([
  loaded,import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-auth.mjs'),import('../private-attendance/owner-overview.mjs')
 ]);
 const {storage,config}=coordinatorFixture(t),main='https://starsoccer.ca/coachdesk',legacy='https://attendance.starsoccer.ca/workspace';
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:JSON.stringify(config),
  COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',COACH_MAIN_SIGNIN_READY:'true'};
 const kept=[],worker=new AttendanceCoordinator({storage,waitUntil:job=>kept.push(job)},env);
 const command={commandId:'fictional_attendance_01',sessionId:'rec00000000000001',playerId:'rec00000000000002',
  attendanceId:'rec00000000000003',expectedStatus:'Not marked',status:'Absent'};
 const date='2025-10-03';
 const verifiedRead=Promise.withResolvers(),release=Promise.withResolvers(),originalFetch=globalThis.fetch;
 let writes=0,status='Not marked';
 globalThis.fetch=async(url,options)=>{
  assert.equal(new URL(url).pathname,'/v0/'+config.baseId+'/'+config.tables.attendance+'/'+command.attendanceId);
  if(options.method==='PATCH'){
   const patch=JSON.parse(options.body);status=patch.fields['Attendance status'];writes++;
  }else if(writes){verifiedRead.resolve();await release.promise;}
  return Response.json({id:command.attendanceId,fields:{Player:[command.playerId],Session:[command.sessionId],
   'Coverage state':'Active','Session date':date,'Web session date':[date],'Web session status':['Completed'],'Attendance status':status}});
 };
 t.after(()=>{release.resolve();globalThis.fetch=originalFetch;});
 await worker.fetch(new Request(main+'/api/bootstrap'));
 createRosterSnapshotStore(worker.store,config).save({observedAt:new Date().toISOString(),sessions:[{id:command.sessionId,date,
  status:'Completed',issues:[],players:[{playerId:command.playerId,attendanceId:command.attendanceId,actualAttendance:'Not marked'}]}]});
 const coaches=createCoachStore({store:worker.store}),auth=createCoachAuth({store:worker.store,coaches}),ticket=auth.createVerifiedSession(OWNER_EMAIL);
 const cookie='__Host-ss_staff='+ticket.token;
 const post=(base,path,input)=>worker.fetch(new Request(base+'/api/'+path,{method:'POST',headers:{cookie,origin:new URL(base).origin,
  'content-type':'application/json','x-csrf-token':ticket.csrf},body:JSON.stringify(input)}));
 const opened=async()=>{const r=await worker.fetch(new Request(legacy+'/api/bootstrap',{headers:{cookie,'X-Coach-Roster':'last-checked','X-Coach-Desk':'full'}}));
  assert.equal(r.status,200);return (await r.json()).desk;};
 const lookup=async()=>{const r=await post(legacy,'attendance/status',{commandId:command.commandId});assert.equal(r.status,200);return r.json();};
 const original=post(main,'attendance',command);
 await Promise.race([verifiedRead.promise,original.then(async r=>{throw Error('Mark ended before readback: '+r.status+' '+JSON.stringify(await r.json()));})]);
 const pending=await opened();
 assert.equal(pending.pendingAttendance[0].commandId,command.commandId);
 assert.equal((await lookup()).state,'pending');
 release.resolve();assert.equal((await original).status,200);
 const confirmed=await lookup();assert.equal(confirmed.state,'confirmed');assert.equal(confirmed.status,'Absent');
 const final=await opened();assert.equal(final.pendingAttendance?.length||0,0);
 assert.equal(final.sessions[0].players[0].actualAttendance,'Absent');
 assert.equal(writes,1);await Promise.all(kept);
});
test('either Coach Desk restores the last roster after a worker restart without waiting on Airtable',async t=>{
 const [{AttendanceCoordinator},{createCoachStore,OWNER_EMAIL},{createCoachAuth}]=await Promise.all([
  loaded,import('../private-attendance/coach-store.mjs'),import('../private-attendance/coach-auth.mjs')
 ]);
 const {storage,config}=coordinatorFixture(t),canonical='https://starsoccer.ca/coachdesk',legacy='https://attendance.starsoccer.ca/workspace';
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'false',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:JSON.stringify(config),
  COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',COACH_MAIN_SIGNIN_READY:'true'};
 const originalFetch=globalThis.fetch;const sessionId='rec00000000000001';let upstream=0,label='First check';
 globalThis.fetch=async url=>{
  upstream++;
  const session=new URL(url).pathname.endsWith('/'+config.tables.sessions);
  return Response.json({records:session?[{id:sessionId,fields:{Session:label,Date:'2026-11-26',Time:'4 PM',Venue:'Fixture field',Capacity:10}}]:[]});
 };
 t.after(()=>{globalThis.fetch=originalFetch;});
 let worker=new AttendanceCoordinator({storage},env);
 await worker.fetch(new Request(legacy+'/api/bootstrap'));
 const coaches=createCoachStore({store:worker.store}),auth=createCoachAuth({store:worker.store,coaches}),owner=auth.createVerifiedSession(OWNER_EMAIL);
 const read=async(base,path,mode)=>{
  const response=await worker.fetch(new Request(base+'/api/'+path,{headers:{
   cookie:'__Host-ss_staff='+owner.token,'X-Coach-Desk':'full','X-Coach-Roster':mode
  }}));assert.equal(response.status,200);const result=await response.json();return path==='bootstrap'?result.desk:result;
 };
 const cold=await read(canonical,'desk','last-checked');assert.equal(cold.sessions[0].label,'First check');assert.equal(cold.rosterLastChecked,undefined);
 assert(upstream>0);const baseline=upstream;label='Latest check';
 worker=new AttendanceCoordinator({storage},env);
 for(const [base,path] of [[legacy,'bootstrap'],[canonical,'desk']]){
  const warm=await read(base,path,'last-checked');assert.equal(warm.rosterLastChecked,true);
  assert.equal(warm.observedAt,cold.observedAt);assert.equal(warm.sessions[0].label,'First check');assert.equal(upstream,baseline);
 }
 const fresh=await read(legacy,'desk','refresh');assert(upstream>baseline);assert.equal(fresh.sessions[0].label,'Latest check');
 assert.equal(fresh.rosterLastChecked,undefined);
});
test('Durable Object initializes shared SQL schema and exposes no public coach or admin roster',async t=>{
 const {AttendanceCoordinator}=await loaded,{storage,config,db}=coordinatorFixture(t);
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'false',ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fictional-test',AIRTABLE_CONFIG:JSON.stringify(config)};
 const worker=new AttendanceCoordinator({storage},env),origin='https://attendance.starsoccer.ca';
 const responses=await Promise.all(['/health','/coach','/api/dashboard','/respond'].map(path=>worker.fetch(new Request(origin+path))));assert.deepEqual(responses.map(r=>r.status),[200,404,404,200]);const html=await responses[3].text();assert(!html.includes('Fictional local preview'));assert(html.includes('Confirm response'));assert.equal(db.prepare('SELECT COUNT(*) AS n FROM responses').get().n,0);
 const bootstrap=await worker.fetch(new Request(origin+'/api/bootstrap'));assert.equal(bootstrap.status,200);assert.match(bootstrap.headers.get('set-cookie'),/Secure/);
});

test('both private owner addresses can read the operations report without giving the legacy address Gmail controls',async t=>{
 const {AttendanceCoordinator}=await loaded,{storage,config,db}=coordinatorFixture(t);
 const legacy='https://attendance.starsoccer.ca/workspace',canonical='https://starsoccer.ca/coachdesk';
 const operations=[],report={lines:[{group:'Sessions',text:'Fixture summary'}],items:[]};
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
   ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:JSON.stringify(config),
   COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',
   COACH_MAIN_SIGNIN_READY:'true',GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',GOOGLE_CLIENT_SECRET:'fictional-secret-for-test-only',
   ATTENDANCE_COORDINATOR:{idFromName:name=>name,get(name){
     assert.equal(name,'private-gmail-ledger-v1');
     return {async fetch(url,options){
       assert.equal(new URL(url).pathname,'/owner-workflows');
       operations.push(JSON.parse(options.body));
       return Response.json(report);
     }};
   }}};
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({records:[]});
 t.after(()=>{globalThis.fetch=originalFetch;});
 const worker=new AttendanceCoordinator({storage},env);
 const read=(base,path,cookie)=>worker.fetch(new Request(base+'/api/'+path,{headers:cookie?{cookie}:undefined}));
 assert.equal((await read(legacy,'owner-workflows')).status,401);
 const owner='starsoccervancouver@gmail.com',other='coach@example.test';
 db.prepare('INSERT INTO coach_users(email,name,role,created_at) VALUES(?,?,?,?)').run(other,'Fixture coach','coach',new Date().toISOString());
 function cookieFor(email){
   const {createHash,randomBytes}=require('node:crypto'),token=randomBytes(32).toString('base64url');
   const version=db.prepare('SELECT session_version FROM coach_users WHERE email=?').get(email).session_version;
   db.prepare('INSERT INTO staff_sessions VALUES(?,?,?,?,?)').run(createHash('sha256').update(token).digest('hex'),email,version,'csrf',Date.now()+60000);
   return '__Host-ss_staff='+token;
 }
 const ownerCookie=cookieFor(owner),coachCookie=cookieFor(other);
 for(const base of [legacy,canonical]){
   assert.equal((await read(base,'owner-workflows',coachCookie)).status,403);
   const response=await read(base,'owner-workflows',ownerCookie);
   assert.equal(response.status,200);
   const {coachRevision,...body}=await response.json();
   assert.equal(coachRevision,(await import('../private-attendance/cloudflare/assets.generated.mjs')).coachRevision);
   assert.deepEqual(body,report);
 }
 assert.equal(operations.length,2);
 assert.equal((await read(legacy,'gmail-sync/status',ownerCookie)).status,404);
});
