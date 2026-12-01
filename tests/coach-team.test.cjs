/* Coaching-team reads use isolated in-memory SQLite and fictional accounts only. */
const {test}=require('node:test'),assert=require('node:assert/strict');
const mods=Promise.all([import('../private-attendance/coach-store.mjs'),import('../private-attendance/sqlite-store.mjs'),import('../private-attendance/coach-auth.mjs'),import('../private-attendance/coach-http.mjs')]);
const rid=n=>'rec'+String(n).padStart(14,'0');
async function setup(t,contactFixture){
 const [{createCoachStore},{openStore},{createCoachAuth},{createCoachHandler}]=await mods,store=openStore();t.after(()=>store.close());
 contactFixture?.beforeCoachStore?.(store);
 const coaches=createCoachStore({store,ownerEmail:'owner@example.test',ownerName:'Fictional Owner'}),owner=coaches.actor('owner@example.test');
 for(const [name,role]of [['one','coach'],['two','coach'],['admin','admin']])coaches.saveUser(owner,{name,email:name+'@example.test',role});
 const one=coaches.actor('one@example.test'),two=coaches.actor('two@example.test'),admin=coaches.actor('admin@example.test');
 coaches.assign(owner,{email:one.email,sessionId:rid(1),assigned:true});
 const ledgerCalls=[],familyLedger={async directory(){ledgerCalls.push('directory');return [];},async detail(id){ledgerCalls.push(id);return {balance:50};}};
 const auth=createCoachAuth({store,coaches}),handler=createCoachHandler({coaches,auth,familyLedger:contactFixture?.ledger||familyLedger,sessionBooks:contactFixture?.sessionBooks,bookingPayments:contactFixture?.bookingPayments,sessionRoster:contactFixture?.sessionRoster,bookOutcome:contactFixture?.bookOutcome,passVisits:contactFixture?.passVisits,attention:contactFixture?.attention||(async({kind})=>({kind})),familyFollowups:async preview=>({preview}),cookieKey:'k'.repeat(43),assets:{},overview:contactFixture?.overview|| (async()=>{throw Error('Team reads must not fetch roster');})});
 const request=(actor,path,payload,headers={})=>{const session=auth.createVerifiedSession(actor.email),origin='https://attendance.starsoccer.ca';return handler(new Request(origin+'/workspace/api/'+path,{method:payload===undefined?'GET':'POST',headers:{origin,'content-type':'application/json',cookie:'__Host-ss_staff='+session.token,'x-csrf-token':session.csrf,...headers},...(payload===undefined?{}:{body:JSON.stringify(payload)})}));};
 return {store,coaches,owner,one,two,admin,request,auth,handler,ledgerCalls};
}
test('the fast roster uses current staff assignments, ignores unsigned requests and keeps legacy reads compatible',async t=>{
 const modes=[];
 const overview=async options=>{
  modes.push(options);
  return {observedAt:'2026-11-20T12:00:00Z',sessions:[1,2].map(i=>({
   id:rid(i),issues:[],players:[{attendanceId:rid(i+10),playerId:rid(i+20),name:'Fixture '+i,guardianName:'Private guardian',actualAttendance:'Absent'}]
  })),...(options.lastChecked?{rosterLastChecked:true}:{})};
 };
 const {coaches,auth,handler,owner,one}=await setup(t,{overview});
 const token=auth.createVerifiedSession(one.email).token;
 const read=async(path,mode,signed=true)=>handler(new Request('https://attendance.starsoccer.ca/workspace/api/'+path,{headers:{
  'X-Coach-Desk':'full',...(mode?{'X-Coach-Roster':mode}:{}),...(signed?{cookie:'__Host-ss_staff='+token}:{})
 }}));
 assert.equal((await (await read('bootstrap','last-checked',false)).json()).desk,undefined);
 assert.equal((await read('desk','last-checked',false)).status,401);assert.equal(modes.length,0);
 for(const path of ['bootstrap','desk']){
  const response=await (await read(path,'last-checked')).json(),desk=path==='bootstrap'?response.desk:response;
  assert.equal(desk.rosterLastChecked,true);assert.deepEqual(desk.sessions.map(row=>row.id),[rid(1)]);
  assert.equal(desk.sessions[0].players[0].guardianName,undefined);
  assert.equal(desk.sessions[0].players[0].actualAttendance,'Absent');assert.deepEqual(desk.notes,[]);assert.deepEqual(desk.tasks,[]);
 }
 coaches.assign(owner,{email:one.email,sessionId:rid(1),assigned:false});
 assert.deepEqual((await (await read('desk','last-checked')).json()).sessions,[]);
 assert.equal((await (await read('desk','refresh')).json()).rosterLastChecked,undefined);
 assert.deepEqual(modes.at(-1),{refresh:true});
 await read('desk');assert.deepEqual(modes.at(-1),{refresh:false});
});
test('owners and admins get minimal team fields while account management stays owner-only',async t=>{
 const {coaches,owner,one,admin,request}=await setup(t);
 for(const actor of [owner,admin]){
  const response=await request(actor,'coaching-team');assert.equal(response.status,200);
  const {coaches:team}=await response.json();assert.equal(team.length,4);
  for(const row of team)assert.deepEqual(Object.keys(row).sort(),['active','assignments','email','name','role']);
  assert.deepEqual(team.find(row=>row.email===one.email).assignments,[rid(1)]);
  assert.equal((await request(actor,'coaching-team/notes',{email:one.email})).status,200);
 }
 assert.equal((await request(one,'coaching-team')).status,403);
 assert.equal((await request(one,'coaching-team/notes',{email:one.email})).status,403);
 assert.equal((await request(admin,'users')).status,403);assert.equal((await request(owner,'users')).status,200);
 assert.throws(()=>coaches.coachingTeam({...one,role:'owner'}),/ACCESS_DENIED/);
 coaches.saveUser(owner,{email:admin.email,name:'Downgraded',role:'coach',expectedVersion:1});
 for(const read of [()=>coaches.coachingTeam(admin),()=>coaches.coachingNotes(admin,one.email)])assert.throws(read,/ACCESS_DENIED/);
 coaches.saveUser(owner,{email:one.email,name:'Disabled',role:'coach',active:false,expectedVersion:1});
 for(const read of [()=>coaches.coachingTeam(one),()=>coaches.coachingNotes(one,one.email)])assert.throws(read,/ACCOUNT_NOT_ACTIVE/);
});
test('Review checks the exact attended visit and the confirmed balance before offering to receive money',async t=>{
 const target={attendanceId:rid(1),sessionId:rid(2),playerId:rid(3)},path='review-visit-balance';
 const row={...target,scope:'session',status:'due',attendanceStatus:'Present',bookingId:rid(4),familyId:rid(5),familyName:'Parent',amountDue:18.75};
 const rows=[row,{...row,attendanceId:rid(7),sessionId:rid(8),amountDue:25}],pending=[];
 const {owner,one,coaches,request}=await setup(t,{sessionBooks:async options=>{assert.deepEqual(options,{unpaid:true,refresh:true});return {rows};},
  bookingPayments:async op=>{assert.equal(op,'pending-booking-payments');return pending;}});
 const read=async()=>{const response=await request(owner,path,target);assert.equal(response.status,200);return response.json();};
 assert.equal((await request(one,path,target)).status,403);
 assert.equal((await request(owner,path,{...target,sessionId:'bad'})).status,400);
 const due={state:'due',bookingId:row.bookingId,familyId:row.familyId,payerName:'Parent',dueCents:1875,payerDueCents:1875};
 assert.deepEqual(await read(),due);
 const command={id:'fictional-payment-12345',familyId:row.familyId};coaches.rememberPayment(owner,command,'Parent');
 assert.deepEqual(await read(),{state:'pending'});coaches.awaitPaymentBalance(owner,command.id);
 assert.deepEqual(await read(),{...due,paymentBalances:[{id:command.id,remainingDueCents:1875}]});
 pending.push({id:rid(10),familyId:row.familyId});assert.deepEqual(await read(),{state:'pending'});pending.pop();
 row.attendanceStatus='Absent';assert.deepEqual(await read(),{state:'review'});row.attendanceStatus='Present';
 rows.push({...row});assert.deepEqual(await read(),{state:'review'});rows.pop();
 for(const state of ['paid','no-charge','review']){row.status=state;assert.deepEqual(await read(),{state});}
 row.scope='booking';row.attendanceOptions=[{id:target.attendanceId,sessionId:target.sessionId,status:'Present'}];
 row.status='package';row.sessionLabel='Pass or package';assert.deepEqual(await read(),{state:'package'});
 row.status='due';row.attendanceBilled=true;assert.deepEqual(await read(),{...due,state:'shared'});
});
test('booking and roster shortcuts include the same whole-payer Overview total for an owner',async t=>{
 const visit={attendanceId:rid(1),sessionId:rid(2),playerId:rid(3)};
 const row={...visit,scope:'session',status:'due',attendanceStatus:'Present',bookingId:rid(4),familyId:rid(5),amountDue:17.25};
 const sibling={...row,playerId:rid(6),attendanceId:rid(7),bookingId:rid(8),amountDue:11.25};
 const unlinked={...row,familyId:null,attendanceId:rid(9),bookingId:rid(10),amountDue:8.15};
 const rows=[row,sibling,{...sibling}, {...sibling,bookingId:null,amountDue:1.50},
  {...sibling,bookingId:rid(11),status:'upcoming',amountDue:25},unlinked,
  {...unlinked,attendanceId:rid(12),bookingId:null,amountDue:2.10},
  {...unlinked,attendanceId:rid(13),bookingId:rid(14),playerId:rid(15),amountDue:9}];
 let reads=0;
 const {owner,admin,coaches,request}=await setup(t,{sessionBooks:async()=>{reads++;return {rows};}});
 coaches.saveUser(owner,{email:admin.email,name:'Finance admin',role:'super_admin',expectedVersion:1});
 async function book(person,actor=owner){return (await request(actor,'session-books',{view:'statement'},{'X-Coach-Balance':'booking-'+person.bookingId})).json();}
 async function roster(person,actor=owner){return (await request(actor,'review-visit-balance',{
  attendanceId:person.attendanceId,sessionId:person.sessionId,playerId:person.playerId
 })).json();}
 for(const [person,expected] of [[row,3000],[unlinked,1025]]){
  const booking=await book(person);
  assert.equal(booking.payerDueCents,expected);
  assert.deepEqual(booking.rows,[person]);
  assert.equal((await roster(person)).payerDueCents,expected);
 }
 assert.equal((await book(row,admin)).payerDueCents,undefined);assert.equal((await roster(row,admin)).payerDueCents,undefined);
 const family=await request(owner,'session-books',{view:'statement'},{'X-Coach-Balance':'family-'+row.familyId});
 assert.equal((await family.json()).payerDueCents,undefined);
 assert.equal(reads,7,'the shortcut total uses the same ledger read as its booking or roster detail');
});
test('authored notes include inactive coaches, exclude archived and other authors, and cap newest results at 200',async t=>{
 const {store,coaches,owner,one,two,admin,request}=await setup(t);
 for(let n=0;n<203;n++)store.run('INSERT INTO coach_notes(id,author_email,session_id,category,body,created_at,updated_at,version,archived,goal_json) VALUES(?,?,?,?,?,?,?,1,?,?)','note_'+String(n).padStart(3,'0'),n===202?two.email:one.email,rid(1),'Goal','Fictional authored note','2026-10-01',new Date(Date.UTC(2026,9,1,0,n)).toISOString(),n===201?1:0,JSON.stringify({status:'planned'}));
 coaches.saveUser(owner,{email:one.email,name:'Past Coach',role:'coach',active:false,expectedVersion:1});
 const notes=coaches.coachingNotes(admin,one.email.toUpperCase());assert.equal(notes.length,200);
 assert.equal(notes[0].id,'note_200');assert.equal(notes.at(-1).id,'note_001');
 assert(notes.every(row=>row.author_email===one.email&&!row.archived&&!Object.hasOwn(row,'goal_json')));assert.deepEqual(notes[0].goal,{status:'planned'});
 const response=await request(owner,'coaching-team/notes',{email:one.email});assert.equal(response.status,200);assert.deepEqual((await response.json()).notes,notes);
 assert.equal(coaches.coachingTeam(owner).find(row=>row.email===one.email).active,0);
 for(const email of ['',null,7,'bad email'])assert.equal((await request(admin,'coaching-team/notes',{email})).status,400);
 assert.equal((await request(admin,'coaching-team/notes',{})).status,400);
 assert.equal((await request(admin,'coaching-team/notes',{email:one.email,role:'owner'})).status,400);
 assert.equal((await request(admin,'coaching-team/notes',{email:'missing@example.test'})).status,404);
});
test('only owner and super admin can remove directory profiles, preserving assigned rosters and family history across reloads',async t=>{
 const byRoster=rid(31),byRegistration=rid(32),other=rid(33),familyId=rid(91);
 const registered=[{id:byRegistration,name:'Same Name',familyId},{id:other,name:'Same Name',familyId}];
 const ledgerHistory={balance:40,bookings:[{id:rid(81)}],payments:[{id:rid(82)}]};
 const attendance={playerId:byRoster,attendanceId:rid(55),name:'Same Name',actualAttendance:'Present'};
 const roster={sessions:[{id:rid(1),players:[attendance,{playerId:other,name:'Same Name'}]},{id:rid(2),players:[{playerId:byRegistration,name:'Same Name'}]}]};
 let rosterReads=0,registryReads=0;
 const {coaches,owner,admin,one,auth,handler,request}=await setup(t,{
  overview:async()=>{rosterReads++;return roster;},
  ledger:{registeredPlayers:async()=>{registryReads++;return registered;},detail:async()=>ledgerHistory}
 });
 coaches.saveUser(owner,{email:'super@example.test',name:'Supervisor',role:'super_admin'});
 const elevated=coaches.actor('super@example.test'), path='delete-player-profile';
 for(const actor of [admin,one])assert.equal((await request(actor,path,{playerId:byRoster})).status,403);
 for(const input of [{},{playerId:'no'},{playerId:byRoster,role:'owner'}])assert.equal((await request(owner,path,input)).status,400);
 assert.equal((await request(owner,path)).status,405);
 const ticket=auth.createVerifiedSession(owner.email),origin='https://attendance.starsoccer.ca';
 assert.equal((await handler(new Request(origin+'/workspace/api/'+path,{method:'POST',headers:{origin,'content-type':'application/json',cookie:'__Host-ss_staff='+ticket.token},body:JSON.stringify({playerId:byRoster})}))).status,403);
 assert.equal(rosterReads,0);assert.equal(registryReads,0);
 assert.equal((await request(owner,path,{playerId:rid(99)})).status,404);
 // Remove the registration-only player before they appear on a later roster.
 roster.sessions[1].players=[];
 for(const [actor,playerId] of [[owner,byRegistration],[elevated,byRoster]]){
  const removed=await request(actor,path,{playerId});assert.equal(removed.status,200);assert.deepEqual(await removed.json(),{playerId});
 }
 roster.sessions[1].players=[{playerId:byRegistration,name:'Same Name'}];
 const beforeRetry=[rosterReads,registryReads];
 assert.deepEqual(await (await request(owner,path,{playerId:byRoster})).json(),{playerId:byRoster});
 assert.deepEqual([rosterReads,registryReads],beforeRetry);
 assert.deepEqual(coaches.audit(owner).filter(row=>row.action==='player-profile-removed').map(row=>[row.target,row.actor_email]).sort(),[[byRoster,elevated.email],[byRegistration,owner.email]]);
 assert.deepEqual(await (await request(elevated,'registered-players')).json(),{players:[registered[1]]});
 assert.deepEqual((await (await request(owner,'family',{familyId})).json()).family,ledgerHistory);
 for(const actor of [owner,elevated,admin,one]){
  const staff=auth.createVerifiedSession(actor.email);
  const bootstrap=await handler(new Request(origin+'/workspace/api/bootstrap',{headers:{cookie:'__Host-ss_staff='+staff.token,'X-Coach-Desk':'full'}}));
  const data=[(await bootstrap.json()).desk,await (await request(actor,'desk')).json(),await (await request(actor,'refresh',{})).json()];
  for(const view of data){
   const [first,second]=view.sessions;
   assert.equal(first.players[0].profileRemoved,true);assert.equal(first.players[0].attendanceId,attendance.attendanceId);
   assert.equal(first.players[0].actualAttendance,'Present');assert.equal(first.players[1].profileRemoved,undefined);
   if(actor===one){assert.equal(second,undefined);assert(!JSON.stringify(view).includes(byRegistration));}
   else assert.equal(second.players[0].profileRemoved,true);
  }
 }
 assert.equal(attendance.profileRemoved,undefined,'shared roster cache remains usable by other operations');
 assert.equal(registered.length,2);
});
test('a removed access grant during a player lookup prevents profile removal',async t=>{
 let started,release;
 const lookupStarted=new Promise(resolve=>{started=resolve;}),continueLookup=new Promise(resolve=>{release=resolve;});
 const playerId=rid(92);
 const {owner,coaches,request}=await setup(t,{overview:async()=>{started();await continueLookup;return {sessions:[{id:rid(1),players:[{playerId}]}]};}});
 const account={email:'super@example.test',name:'Supervisor'};
 coaches.saveUser(owner,{...account,role:'super_admin'});
 const pending=request(coaches.actor(account.email),'delete-player-profile',{playerId});
 await lookupStarted;coaches.saveUser(owner,{...account,role:'admin',expectedVersion:1});release();
 assert.equal((await pending).status,401);
 assert.equal(coaches.playerProfileRemoved(owner,playerId),false);
});
test('restoring a deleted profile returns the original player to their assigned directory and preserves the ledger',async t=>{
 const rosterId=rid(31),registrationId=rid(32),activeId=rid(33),familyId=rid(91);
 const registered=[
  {id:registrationId,name:'Alex Sample',familyId},
  {id:activeId,name:'Active Player',familyId}
 ];
 const attendance={playerId:rosterId,name:'Alex Sample',attendanceId:rid(50),age:11,actualAttendance:'Present'};
 const roster={sessions:[{id:rid(1),label:'Friday training',date:'2026-11-27',players:[attendance]},{id:rid(2),players:[{playerId:activeId,name:'Active Player'}]}]};
 const ledger={balance:40,bookings:[{id:rid(81)}],payments:[{id:rid(82)}]};
 const legacyDate='2000-10-01T12:00:00.000Z';
 const {coaches,owner,one,request}=await setup(t,{
  overview:async()=>roster,ledger:{
   registeredPlayers:async()=>registered,detail:async()=>ledger,
   async familyLabels(ids){assert.deepEqual(ids,[familyId]);return new Map([[familyId,'Sample family']]);}
  },
  beforeCoachStore(store){
   // Simulate a directory last opened on the original release, before restore existed.
   store.run('CREATE TABLE removed_player_profiles(player_id TEXT PRIMARY KEY,removed_at TEXT NOT NULL,removed_by TEXT NOT NULL)');
   store.run('INSERT INTO removed_player_profiles VALUES(?,?,?)',registrationId,legacyDate,'owner@example.test');
  }
 });
 coaches.saveUser(owner,{name:'Elevated Coach',email:'elevated@example.test',role:'super_admin'});
 const elevated=coaches.actor('elevated@example.test');
 async function deleted(actor){
  const response=await request(actor,'deleted-player-profiles');assert.equal(response.status,200);
  return (await response.json()).players;
 }
 const restore=(actor,row)=>request(actor,'restore-player-profile',{playerId:row.id,removalKey:row.removalKey});
 const audit=()=>coaches.audit(owner).filter(row=>row.action==='player-profile-restored');
 assert.equal((await request(elevated,'delete-player-profile',{playerId:rosterId})).status,200);
 const rows=await deleted(owner);assert.deepEqual(rows.map(row=>row.id),[rosterId,registrationId]);
 assert.deepEqual(rows.map(row=>row.name),['Alex Sample','Alex Sample']);
 assert.deepEqual(rows.map(row=>row.context),['Friday training','Sample family']);
 assert.deepEqual(rows.map(row=>row.removedBy),[elevated.name,owner.name]);
 assert.equal(rows[1].removedAt,legacyDate);assert(rows.every(row=>row.removalKey));
 assert.deepEqual(await deleted(elevated),rows);
 assert.equal((await (await request(one,'desk')).json()).sessions[0].players[0].profileRemoved,true);
 // Two consoles restore the same deletion. Only one state transition should be audited.
 const concurrent=await Promise.all([restore(elevated,rows[0]),restore(owner,rows[0])]);
 for(const result of concurrent){assert.equal(result.status,200);assert.deepEqual(await result.json(),{playerId:rosterId});}
 assert.deepEqual(audit().map(row=>row.target),[rosterId]);
 assert.deepEqual((await deleted(owner)).map(row=>row.id),[registrationId]);
 const desk=await (await request(one,'refresh',{})).json();assert.deepEqual(desk.sessions.map(row=>row.id),[rid(1)]);
 const [player]=desk.sessions[0].players;assert.equal(player.profileRemoved,undefined);
 assert.equal(player.playerId,rosterId);assert.equal(player.attendanceId,attendance.attendanceId);assert.equal(player.actualAttendance,'Present');
 assert.deepEqual((await (await request(owner,'registered-players')).json()).players,[registered[1]]);
 assert.equal((await restore(owner,rows[1])).status,200);
 assert.deepEqual(await deleted(elevated),[]);
 assert.deepEqual((await (await request(elevated,'registered-players')).json()).players,registered);
 assert.deepEqual((await (await request(owner,'family',{familyId})).json()).family,ledger);
 // A retry from an old screen must never reverse a newer deletion of the very same ID.
 assert.equal((await request(owner,'delete-player-profile',{playerId:rosterId})).status,200);
 const [again]=await deleted(owner);assert.notEqual(again.removalKey,rows[0].removalKey);
 const stale=await restore(elevated,rows[0]);assert.equal(stale.status,409);assert.equal((await stale.json()).error,'PROFILE_DELETION_CHANGED');
 assert.deepEqual(await deleted(owner),[again]);assert.equal(audit().length,2);
 assert.equal((await restore(elevated,again)).status,200);assert.deepEqual(await deleted(owner),[]);
});
test('only owner and super admin can list and restore removed profiles',async t=>{
 let reads=0;
 const {coaches,owner,one,admin,auth,handler,request}=await setup(t,{
  overview:async()=>{reads++;return {sessions:[]};},ledger:{registeredPlayers:async()=>{reads++;return [];}}
 });
 const listing='deleted-player-profiles',restoring='restore-player-profile',playerId=rid(61);
 assert.deepEqual(await (await request(owner,listing)).json(),{players:[]});
 assert.equal(reads,0,'an empty list needs no roster or family ledger lookups');
 coaches.removePlayerProfile(owner,playerId);
 for(const actor of [one,admin]){
  assert.equal((await request(actor,listing)).status,403);
  assert.equal((await request(actor,restoring,{playerId,removalKey:'untrusted'})).status,403);
 }
 assert.equal(reads,0,'denied list and restore cannot read families or rosters');
 assert.equal((await request(owner,listing,{})).status,405);
 assert.equal((await request(owner,restoring)).status,405);
 const {players}=await (await request(owner,listing)).json(),{removalKey}=players[0];
 const ticket=auth.createVerifiedSession(owner.email),origin='https://attendance.starsoccer.ca';
 for(const path of [listing,restoring])assert.equal((await handler(new Request(origin+'/workspace/api/'+path))).status,401);
 const missingCsrf=await handler(new Request(origin+'/workspace/api/'+restoring,{method:'POST',headers:{origin,'content-type':'application/json',cookie:'__Host-ss_staff='+ticket.token},body:JSON.stringify({playerId,removalKey})}));
 assert.equal(missingCsrf.status,403);
 for(const input of [{playerId},{playerId:'bad',removalKey},{playerId,removalKey,role:'owner'}])assert.equal((await request(owner,restoring,input)).status,400);
 assert.equal((await request(owner,restoring,{playerId:rid(62),removalKey})).status,404);
 assert(coaches.playerProfileRemoved(owner,playerId));
 assert.equal(coaches.audit(owner).filter(row=>row.action==='player-profile-restored').length,0);
});
test('resolving historic deleted names rechecks the staff account before returning them',async t=>{
 const account={name:'Elevated Coach',email:'elevated@example.test'},playerId=rid(92);
 let demote;
 const {store,coaches,owner,request}=await setup(t,{
  overview:async()=>{demote();return {sessions:[{id:rid(1),players:[{playerId,name:'Protected Player'}]}]};},
  ledger:{registeredPlayers:async()=>{demote();return [];}}
 });
 coaches.saveUser(owner,{...account,role:'super_admin'});
 store.run('INSERT INTO removed_player_profiles(player_id,removed_at,removed_by) VALUES(?,?,?)',playerId,'2000-01-01T00:00:00.000Z',owner.email);
 demote=()=>{coaches.saveUser(owner,{...account,role:'admin',expectedVersion:1});demote=()=>{};};
 const response=await request(coaches.actor(account.email),'deleted-player-profiles');
 assert.equal(response.status,401);assert(!(await response.text()).includes('Protected Player'));
 assert(coaches.playerProfileRemoved(owner,playerId));
});
test('family access is owner-granted, checked before reads, and immediately revocable',async t=>{
 const {coaches,owner,admin,one,auth,handler,request,ledgerCalls}=await setup(t);
 const familyId=rid(20), setting={email:admin.email,name:'Admin',role:'super_admin',expectedVersion:1};
 for(const actor of [one,admin]){
  assert.equal((await request(actor,'families')).status,403);
  assert.equal((await request(actor,'family',{familyId})).status,403);
  assert.equal((await request(actor,'users/save',setting)).status,403);
 }
 assert.deepEqual(ledgerCalls,[]);
 assert.equal((await request(owner,'users/save',setting)).status,200);
 const elevated=coaches.actor(admin.email),oldSession=auth.createVerifiedSession(admin.email);
 assert.equal(coaches.full(elevated),true);
 assert.equal((await request(elevated,'users/save',{...setting,email:one.email})).status,403);
 for(const actor of [owner,elevated]){
  assert.equal((await request(actor,'families')).status,200);
  assert.equal((await request(actor,'family',{familyId:'invalid'})).status,400);
  const result=await request(actor,'family',{familyId});assert.equal(result.status,200);
  assert.equal((await result.json()).family.balance,50);
 }
 assert.deepEqual(ledgerCalls,['directory',familyId,'directory',familyId]);
 assert.equal((await request(owner,'users/save',{...setting,role:'admin',expectedVersion:2})).status,200);
 assert.equal((await handler(new Request('https://attendance.starsoccer.ca/workspace/api/families',{headers:{cookie:'__Host-ss_staff='+oldSession.token}}))).status,401);
 assert.equal((await request(admin,'families')).status,403);
 assert.equal((await request(admin,'coaching-team')).status,200);
 assert.throws(()=>coaches.requireFamilyAccess(elevated),/ACCESS_DENIED/);
});
test('Books and Home unpaid require the stored finance grant and select exact-session dues',async t=>{
 let reads=0,options;
 const checkedAt=Date.UTC(2026,10,20);
 const contact={guardian:'Books-only guardian',email:'fictional@example.test',phone:'555-0100'};
 const due={scope:'session',status:'due',amountDue:25,contact};
 const receipts=[{id:rid(15),familyId:rid(20),playerId:null,accountName:'Paid family',method:'Cash',amount:10,date:'2026-11-18',unapplied:0}],asOf='2026-11-20';
 const rows=[due,{...due,scope:'booking'},{...due,status:'upcoming'},{...due,status:'review'},
  {...due,status:'paid',amountDue:0},{...due,amountDue:null},{...due,amountDue:'25'},{...due,amountDue:-25}];
 const {coaches,owner,admin,one,auth,handler,request}=await setup(t,{
  sessionBooks:async input=>{reads++;options=input;return {rows,asOf,receipts,checkedAt,privateDiagnostic:'internal'};},overview:async()=>({sessions:[]})
 });
 const origin='https://attendance.starsoccer.ca',route=origin+'/workspace/api/session-books';
 assert.equal((await handler(new Request(route))).status,401);
 for(const actor of [one,admin]){
  assert.equal((await (await request(actor,'desk')).json()).booksAvailable,undefined);
  for(const input of [{},{view:'unpaid'},{view:'payments'},{role:'owner'}])assert.equal((await request(actor,'session-books',input)).status,403);
 }
 for(const input of [{view:'all'},{view:null},{view:['unpaid']},{sessionId:rid(1)},{view:'unpaid',familyAccess:true}])
  assert.equal((await request(owner,'session-books',input)).status,400);
 assert.equal((await request(owner,'session-books')).status,405);
 const ownerSession=auth.createVerifiedSession(owner.email);
 assert.equal((await handler(new Request(route,{method:'POST',headers:{cookie:'__Host-ss_staff='+ownerSession.token},body:'{}'}))).status,403);
 coaches.saveUser(owner,{email:admin.email,name:'Finance admin',role:'super_admin',expectedVersion:1});
 for(const actor of [one,owner,admin]){
  assert.equal((await (await request(actor,'desk')).json()).booksAvailable,actor===one?undefined:true);
  const session=auth.createVerifiedSession(actor.email);
  const bootstrap=await handler(new Request(origin+'/workspace/api/bootstrap',{headers:{cookie:'__Host-ss_staff='+session.token,'X-Coach-Desk':'full'}}));
  for(const response of [bootstrap,await request(actor,'desk'),await request(actor,'refresh',{}),await request(actor,'session',{sessionId:rid(1)})]){
   assert.equal(response.status,200);assert.doesNotMatch(await response.text(),/Books-only|amountDue|privateDiagnostic/);
  }
 }
 assert.equal(reads,0,'Books are fetched exclusively through their authorized route');
 for(const actor of [owner,admin]){
  const full=await request(actor,'session-books',{});assert.equal(full.status,200);
  assert.equal(full.headers.get('cache-control'),'no-store');
  assert.deepEqual(await full.json(),{rows,asOf,receipts});
  const home=await request(actor,'session-books',{view:'unpaid'});assert.equal(home.status,200);
  assert.deepEqual(await home.json(),{rows:[{scope:'session',status:'due',amountDue:25}],checkedAt,recentPayments:[{
   receiptId:rid(15),familyId:rid(20),payerName:'Paid family',method:'Cash',date:'2026-11-18',amountCents:1000,recordedAt:Date.parse('2026-11-18')}]});
  assert.deepEqual(options,{unpaid:true});
  const payments=await request(actor,'session-books',{view:'payments'});
  assert.equal(payments.status,200);
  assert.deepEqual(await payments.json(),{checkedAt,receipts:[{id:rid(15),familyId:rid(20),accountName:'Paid family',searchNames:['Paid family'],
   date:'2026-11-18',method:'Cash',amount:10,recordedAt:Date.parse('2026-11-18')}]});
  assert.deepEqual(options,{unpaid:true});
 }
 assert.equal(reads,6);
 const refresh=await handler(new Request(route,{method:'POST',headers:{origin,cookie:'__Host-ss_staff='+ownerSession.token,
  'X-CSRF-Token':ownerSession.csrf,'X-Coach-Refresh':'unpaid','Content-Type':'application/json'},body:JSON.stringify({view:'unpaid'})}));
 assert.equal(refresh.status,200);
 assert.deepEqual(options,{unpaid:true,refresh:true});
 const openingRefresh=await handler(new Request(route,{method:'POST',headers:{origin,cookie:'__Host-ss_staff='+ownerSession.token,
  'X-CSRF-Token':ownerSession.csrf,'X-Coach-Refresh':'unpaid','X-Coach-Roster':'last-checked','Content-Type':'application/json'},body:JSON.stringify({view:'unpaid'})}));
 assert.equal(openingRefresh.status,200);
 assert.deepEqual(options,{unpaid:true,refresh:true,openingRoster:true});
});

test('a selected balance refresh returns only the current unpaid bookings for that selection',async t=>{
 const row={scope:'session',status:'due',amountDue:25,bookingId:rid(10),familyId:rid(20),playerId:rid(30),contact:{guardian:'Fixture parent'}};
 const sibling={...row,bookingId:rid(11),playerId:rid(31)};
 const unlinked={...row,bookingId:rid(12),familyId:null};
 const checkedAt=1760000000000;
 const rows=[row,sibling,unlinked,{...row,status:'paid'}, {...row,amountDue:'25'}, {...row,scope:'family'}];
 const receipts=[{familyId:row.familyId,amount:40},{familyId:null,playerId:row.playerId,amount:15},{familyId:rid(99),amount:50}];
 let expectedOptions={unpaid:true,refresh:true};
 const {auth,handler,owner,one}=await setup(t,{sessionBooks:async options=>{
  assert.deepEqual(options,expectedOptions);return {rows,receipts,checkedAt};
 }});
 async function select(target,actor=owner,payload={},hint=null){
  const session=auth.createVerifiedSession(actor.email),origin='https://attendance.starsoccer.ca';
  return handler(new Request(origin+'/workspace/api/session-books',{method:'POST',headers:{
   origin,cookie:'__Host-ss_staff='+session.token,'X-CSRF-Token':session.csrf,'Content-Type':'application/json','X-Coach-Balance':target,
   ...(hint===null?{}:{'X-Coach-Balance-Checked':String(hint)})
  },body:JSON.stringify(payload)}));
 }
 for(const [target,expected] of [['family-'+row.familyId,[row,sibling]],['booking-'+row.bookingId,[row]],['player-'+row.playerId,[unlinked]],['booking-'+rid(88),[]]]){
  const response=await select(target);
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{rows:expected,checkedAt});
 }
 assert.equal((await select('family-invalid')).status,400);
 assert.equal((await select('family-'+row.familyId,owner,{view:'payments'})).status,400);
 for(const [target,expectedRows,expectedReceipts] of [
  ['family-'+row.familyId,rows.filter(r=>r.familyId===row.familyId),[receipts[0]]],
  ['player-'+row.playerId,[unlinked],[receipts[1]]]]){
  const report=await (await select(target,owner,{view:'statement'})).json();
  assert.deepEqual(report.rows.map(r=>r.status),expectedRows.map(r=>r.status));
  assert.deepEqual(report.receipts,expectedReceipts);
 }
 assert.equal((await select('family-'+row.familyId,one,{view:'statement'})).status,403);
 assert.equal((await select('family-'+row.familyId,one)).status,403);
 assert.equal((await select('family-'+row.familyId,owner,{view:'statement'},'invalid')).status,200);
 expectedOptions={unpaid:true,refresh:true,fromCheckedAt:checkedAt};
 assert.equal((await select('family-'+row.familyId,owner,{view:'statement'},checkedAt)).status,200);
 assert.equal((await select('family-'+row.familyId,one,{view:'statement'},checkedAt)).status,403);
});

test('Books discard financial data when sign-in or grant changes during a read',async t=>{
 for(const change of ['downgrade','sign-out','remove grant','revoked with provider failure']){
  await t.test(change,async t=>{
   let invalidate;
   const {store,coaches,owner,admin,auth,handler}=await setup(t,{sessionBooks:async()=>{
    invalidate();
    if(change==='revoked with provider failure')throw Error('private upstream diagnostic');
    return {rows:[{status:'due',contact:{guardian:'Books-only guardian'}}]};
   }});
   coaches.saveUser(owner,{email:admin.email,name:'Finance admin',role:'super_admin',expectedVersion:1});
   const session=auth.createVerifiedSession(admin.email),origin='https://attendance.starsoccer.ca';
   invalidate=()=>{
    if(change==='remove grant')store.run('UPDATE coach_users SET family_access=0 WHERE email=?',admin.email);
    else if(change==='downgrade')coaches.saveUser(owner,{email:admin.email,name:'Ordinary admin',role:'admin',expectedVersion:2});
    else auth.logout(session.token);
   };
   const response=await handler(new Request(origin+'/workspace/api/session-books',{method:'POST',headers:{
    origin,cookie:'__Host-ss_staff='+session.token,'x-csrf-token':session.csrf,'content-type':'application/json'
   },body:JSON.stringify(change==='remove grant'?{view:'unpaid'}:change==='downgrade'?{view:'payments'}:{})}));
   assert.equal(response.status,change==='remove grant'?403:401);
   assert.doesNotMatch(await response.text(),/Books-only|private upstream diagnostic/);
  });
 }
});

test('Books recheck authorization after reading the request and before starting financial reads',async t=>{
 let reads=0,controller;
 const {coaches,owner,admin,auth,handler}=await setup(t,{sessionBooks:async()=>{reads++;return {rows:[]};}});
 coaches.saveUser(owner,{email:admin.email,name:'Finance admin',role:'super_admin',expectedVersion:1});
 const session=auth.createVerifiedSession(admin.email),origin='https://attendance.starsoccer.ca';
 const body=new ReadableStream({start(stream){controller=stream;}});
 const pending=handler(new Request(origin+'/workspace/api/session-books',{method:'POST',duplex:'half',body,headers:{
  origin,cookie:'__Host-ss_staff='+session.token,'x-csrf-token':session.csrf,'content-type':'application/json'
 }}));
 auth.logout(session.token);
 controller.enqueue(new TextEncoder().encode('{}'));controller.close();
 assert.equal((await pending).status,401);assert.equal(reads,0);
});

test('directory shares recent verified links, expires and refreshes without caching failed reads',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const family=rid(1),player=rid(2),recent={reuseRecent:true};
 let reads=0,now=0,linked=true,fail=false;
 const ledger=createFamilyLedger(async table=>{
  reads++;
  if(fail && table==='players')throw new Error('read failed');
  return table==='families'?[{id:family,fields:{'Guardian name':'Guardian',Players:[player]}}]:
   [{id:player,fields:{Player:'Child',Family:linked?[family]:[]}}];
 },{clock:()=>now});
 const [first,second]=await Promise.all([ledger.directory(recent),ledger.directory(recent)]);
 assert.deepEqual(first,second);assert.equal(first[0].name,'Guardian');assert.equal(reads,2);
 linked=false;now=29999;await ledger.directory(recent);assert.equal(reads,2);
 now=30000;assert.deepEqual((await ledger.directory(recent))[0].playerIds,[]);assert.equal(reads,4);
 ledger.invalidateDirectory();fail=true;await assert.rejects(()=>ledger.directory(recent),/read failed/);
 fail=false;linked=true;assert.deepEqual((await ledger.directory(recent))[0].playerIds,[player]);assert.equal(reads,8);
});
test('family cards load only unlinked players alongside named families, then reuse families to verify session links',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const reads=[],family=rid(1),player=rid(2),conflict=rid(3);
 let releasePlayers;
 const ledger=createFamilyLedger(async (table,fields,ids,filter)=>{
  reads.push(table);
  if(table==='families')return [{id:family,fields:{'Guardian name':'Guardian',Players:[player,conflict]}}];
  if(filter){assert.equal(filter,'NOT({Family})');return [];}
  await new Promise(resolve=>{releasePlayers=resolve;});
  return [{id:player,fields:{Family:[family]}},{id:conflict,fields:{Family:[rid(4),family]}}];
 });
 const names={reuseRecent:true,includePlayerLinks:false},full={reuseRecent:true};
 assert.deepEqual(await ledger.directory(names),[{id:family,name:'Guardian'}]);
 assert.deepEqual(reads,['families','players']);
 const linked=ledger.directory(full);
 assert.deepEqual(await ledger.directory(names),[{id:family,name:'Guardian'}]);
 releasePlayers();
 assert.deepEqual(await linked,[{id:family,name:'Guardian',playerIds:[player]}]);
 assert.deepEqual(reads,['families','players','players']);
});
test('directory names recheck the sign-in after reading the ledger',async t=>{
 let started,finish,options;
 const waiting=new Promise(resolve=>{started=resolve;});
 const {auth,owner,handler}=await setup(t,{ledger:{async directory(input){
  options=input;started();await new Promise(resolve=>{finish=resolve;});return [{id:rid(1),name:'Guardian'}];
 }}});
 const session=auth.createVerifiedSession(owner.email);
 const pending=handler(new Request('https://attendance.starsoccer.ca/workspace/api/families',{headers:{
  cookie:'__Host-ss_staff='+session.token,'X-Coach-Family-View':'names'
 }}));
 await waiting;auth.logout(session.token);finish();
 const response=await pending;
 assert.equal(response.status,401);assert(!JSON.stringify(await response.json()).includes('Guardian'));
 assert.deepEqual(options,{reuseRecent:true,includePlayerLinks:false});
});
test('missing-parent cards fetch only their potential children, in bounded batches, and verify each family link',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const known=rid(1),missing=rid(2),unlinked=rid(3),child=rid(4),sibling=rid(5),other=rid(6),shared=rid(7);
 const dangling=Array.from({length:100},(_,i)=>rid(i+10));
 const families=[
  {id:known,fields:{'Guardian name':' Parent ',Players:[rid(9)]}},
  {id:missing,fields:{'Guardian name':' ',Players:[sibling,child,child,other,shared,'bad-id',...dangling]}},
  {id:unlinked,fields:{}}
 ];
 const players=[
  {id:child,fields:{Player:'Casey',Family:[missing]}},{id:sibling,fields:{Player:' Jordan ',Family:[missing]}},
  {id:other,fields:{Player:'Private',Family:[known]}},{id:shared,fields:{Player:'Ambiguous',Family:[missing,known]}},
  {id:rid(9),fields:{Player:'Known child',Family:[known]}},
  {id:rid(110),fields:{Player:' Solo ',Family:[]}},
  {id:rid(111),fields:{Player:'Inactive child','Player status':'Inactive'}},
  {id:rid(112),fields:{Player:'Unknown (name pending)'}},
  {id:rid(114),fields:{Player:'  '}},
  {id:rid(113),fields:{Player:'Wrong field shape',Family:''}},
  {id:rid(14),fields:{Player:'Inconsistent reverse link'}},
  {id:'bad-id',fields:{Player:'Malformed ID'}}
 ];
 const lookup=[];
 const ledger=createFamilyLedger(async(table,fields,ids,formula)=>{
  if(table==='families')return families;
  if(formula){
   assert.match(formula,/NOT\(\{Family\}\)/);
   ids=Array.from(formula.matchAll(/RECORD_ID\(\)='(rec[a-zA-Z0-9]{14})'/g),match=>match[1]);
   lookup.push(ids);
   return players.filter(row=>!row.fields.Family?.length || ids.includes(row.id));
  }
  lookup.push(ids);
  return players.filter(row=>!ids || ids.includes(row.id));
 });
 const names={includePlayerLinks:false,reuseRecent:true};
 const expected=[
  {id:missing,name:'Jordan, Casey',needsParentName:true},
  {id:known,name:'Parent'},
  {id:unlinked,name:'Parent name unavailable',needsParentName:true},
  {id:rid(110),name:'Solo',unlinkedPlayer:true,needsParentName:true},
  {id:rid(112),name:'Unknown (name pending)',unlinkedPlayer:true,needsParentName:true}
 ];
 assert.deepEqual(await ledger.directory(names),expected);
 assert.deepEqual(lookup.map(batch=>batch.length),[100,4]);
 assert.deepEqual(lookup.flat(),[sibling,child,other,shared,...dangling]);
 assert.deepEqual(await ledger.directory({...names,includePlayerLinks:true}),[
  {...expected[0],playerIds:[sibling,child]}, {...expected[1],playerIds:[rid(9)]}, {...expected[2],playerIds:[]},
  {...expected[3],playerIds:[rid(110)]}, {...expected[4],playerIds:[rid(112)]}
 ]);
 assert.equal(lookup.length,3);
 assert.deepEqual(await ledger.directory(names),expected);
 assert.equal(lookup.length,3);
 assert(!(await ledger.registeredPlayers()).some(player=>player.id===rid(112)));
});
test('the family directory hides deleted unlinked players and shows them again after restoration',async t=>{
 const player=rid(31),registered=rid(32),family=rid(33);
 const rows=[{id:player,name:'Removed child',needsParentName:true,unlinkedPlayer:true},
  {id:registered,name:'Current child',needsParentName:true,unlinkedPlayer:true},{id:family,name:'Parent'}];
 const {coaches,owner,request}=await setup(t,{ledger:{directory:async()=>rows}});
 coaches.removePlayerProfile(owner,player,{name:'Removed child'});
 assert.deepEqual((await (await request(owner,'families')).json()).families,rows.slice(1));
 const [{removalKey}]=coaches.deletedPlayerProfiles(owner);
 coaches.restorePlayerProfile(owner,player,removalKey);
 assert.deepEqual((await (await request(owner,'families')).json()).families,rows);
});
test('family detail batches linked history at the Airtable page limit and rechecks payments on each visit',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const id=rid(1),paymentIds=Array.from({length:101},(_,i)=>rid(100+i));
 let amount=50,duplicate=false;const calls=[];
 const ledger=createFamilyLedger(async(table,fields,ids)=>{
  calls.push([table,ids.length]);
  if(table==='families')return [{id,fields:{Payments:paymentIds}}];
  return ids.map((key,i)=>({id:duplicate&&i===1?ids[0]:key,fields:{Family:[id],'Amount CAD':amount}}));
 });
 const first=await ledger.detail(id);
 assert.equal(first.payments.length,101);assert.equal(first.payments[0].amount,50);
 assert.deepEqual(calls,[['families',1],['payments',100],['payments',1]]);
 amount=65;assert.equal((await ledger.detail(id)).payments[0].amount,65);assert.equal(calls.length,6);
 duplicate=true;await assert.rejects(()=>ledger.detail(id),/INCONSISTENT_FAMILY_LINK/);
});
test('family ledger keeps sibling bookings and a shared transfer separate and preserves unknown amounts',async()=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const id=rid(1),row=(n,fields)=>({id:rid(n),fields});
 const tables={families:[row(1,{Family:'Example family','Guardian name':'Example Guardian',Players:[rid(2),rid(3)],Bookings:[rid(4),rid(5)],Payments:[rid(6)],'Verified family receipts CAD':90,'Balance CAD':0})],
  players:[row(3,{Player:'Child B',Family:[id]}),row(2,{Player:'Child A',Family:[id],'Verified applied total CAD':60,'Outstanding CAD':0,'Payment status':'Paid to date'})],
  bookings:[row(4,{Family:[id],Player:[rid(2)],'Verified applied CAD':60}),row(5,{Family:[id],Player:[rid(3)],'Verified applied CAD':30})],
  payments:[row(6,{Family:[id],'Amount CAD':90,Verification:'Verified'})]};
 const ledger=createFamilyLedger(async(table,fields,ids)=>tables[table].filter(r=>!ids||ids.includes(r.id)));
 const family=await ledger.detail(id);
 assert.deepEqual(family.players,['Child A','Child B']);assert.equal(family.payments.length,1);
 assert.deepEqual(family.bookings.map(b=>b.applied),[60,30]);assert.equal(family.balance,0);assert.equal(family.dueNow,null);
 assert.equal(family.name,'Example Guardian / Child A');assert.deepEqual(family.playerProfiles,[{id:rid(2),name:'Child A',applied:60,dueNow:0,paymentStatus:'Paid to date'},{id:rid(3),name:'Child B',applied:null,dueNow:null,paymentStatus:undefined}]);
 assert.equal(await ledger.detail(rid(9)),null);assert.deepEqual(await ledger.directory(),[{id,name:'Example Guardian',playerIds:[rid(2),rid(3)]}]);
 tables.families[0].fields.Players.unshift(rid(10));
 tables.players.push(row(10,{Player:'Different family child',Family:[rid(8)]}));
 tables.families[0].fields['Guardian name']=' ';
 assert.deepEqual(await ledger.directory(),[{id,name:'Child A, Child B',needsParentName:true,playerIds:[rid(2),rid(3)]}]);
 await assert.rejects(()=>ledger.detail(id),/INCONSISTENT_FAMILY_LINK/);
 tables.families[0].fields.Players.shift();
 tables.payments[0].fields.Family=[rid(9)];
 await assert.rejects(()=>ledger.detail(id),/INCONSISTENT_FAMILY_LINK/);
});

test('opening a family profile reads payment credits while history loads on demand',async t=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 const familyId=rid(11),playerId=rid(12),reg=rid(13),booking=rid(14),payment=rid(15),allocation=rid(16),calls=[];
 const fields={
  families:{Family:'Sample family','Guardian name':'Pat',Players:[playerId],'Balance CAD':25,'Website Registrations':[reg],Bookings:[booking],Payments:[payment]},
  players:{Family:[familyId],Player:'Lee'},registrations:{Family:[familyId],Child:'Lee',Booking:[booking]},
  bookings:{Family:[familyId],Player:[playerId]},payments:{Family:[familyId],'Payment Allocations':[allocation],'Amount CAD':15},
  allocations:{Booking:[booking],Payment:[payment],'Applied CAD':15,'Review status':'Verified allocation'}
 };
 const ledger=createFamilyLedger(async(name,selected,ids)=>{
  calls.push(name);
  return ids.map(id=>({id,fields:Object.fromEntries(selected.filter(key=>key in fields[name]).map(key=>[key,fields[name][key]]))}));
 });
 const {owner,one,request}=await setup(t,{ledger,overview:async()=>{calls.push('roster');return {sessions:[]};}});
 assert.equal((await request(one,'family',{familyId,view:'profile'})).status,403);
 assert.equal((await request(owner,'family',{familyId,view:'unknown'})).status,400);assert.deepEqual(calls,[]);
 const summary=await (await request(owner,'family',{familyId,view:'profile'})).json();
 assert.equal(summary.historyDeferred,true);assert.equal(summary.family.balance,25);
 assert.deepEqual(summary.family.playerProfiles[0].notes,[]);assert.equal(summary.family.timeline,undefined);
 assert.deepEqual(calls,['families','players','payments','allocations']);calls.length=0;
 const full=await (await request(owner,'family',{familyId})).json();
 assert.deepEqual(calls,['families','players','payments','allocations','registrations','bookings','allocations','roster']);
 assert.equal(full.family.balance,summary.family.balance);assert.deepEqual(full.family.playerProfiles[0].attendance,[]);
 assert.equal(full.family.registrations[0].child,'Lee');assert.equal(full.family.payments[0].amount,15);
});

test('family history keeps attended, absent and unmarked dates distinct for each player',async t=>{
 const child=rid(22),sibling=rid(23),unrelated=rid(42);
 const detail=()=>({playerProfiles:[{id:child,name:'Alex'},{id:sibling,name:'Jo'}]});
 const entry=(playerId,actualAttendance)=>({playerId,actualAttendance});
 const session=(date,players)=>({id:rid(1),date,label:'Friday class',time:'3:45 PM',location:'Field',players});
 const sessions=[
  session('2025-10-03',[entry(child,'Present'),entry(sibling,'Not marked'),entry(unrelated,'Absent')]),
  session('2025-10-10',[entry(child,'Absent'),entry(sibling,'Present')]),
  session('2099-10-09',[entry(child,'Present')]),
  {...session('2025-10-17',[entry(child,'Not marked')]),status:'Cancelled'}
 ];
 const {request,owner,coaches,one}=await setup(t,{ledger:{detail},overview:async()=>({sessions})});
 const save=(playerId,body)=>coaches.saveNote(owner,{sessionId:rid(1),playerId,body});
 save(child,'Scanning before receiving');save(sibling,'Working on first touch');save(unrelated,'Other player');save(null,'Whole class');
 const archived=save(child,'Archived note');coaches.archiveNote(owner,{id:archived.id,expectedVersion:archived.version});
 assert.equal((await request(one,'family',{familyId:rid(20)})).status,403);
 const result=await request(owner,'family',{familyId:rid(20)});assert.equal(result.status,200);
 const [a,b]=(await result.json()).family.playerProfiles;
 assert.deepEqual(a.notes.map(n=>n.body),['Scanning before receiving']);
 assert.deepEqual(b.notes.map(n=>n.body),['Working on first touch']);
 assert.deepEqual(a.attendance.map(s=>[s.date,s.status]),[['2025-10-10','Absent'],['2025-10-03','Present']]);
 assert.deepEqual(b.attendance.map(s=>[s.date,s.status]),[['2025-10-10','Present'],['2025-10-03','Not marked']]);
});

test('only authorized family staff can read work queues and the owner can review general mailbox subjects',async t=>{
 const {coaches,owner,admin,one,request}=await setup(t);
 const completion={completionToken:'a'.repeat(43)+'.'+'b'.repeat(43),completed:true};
 assert.equal((await request(one,'needs-attention/payments',completion)).status,403);
 assert.equal((await request(owner,'needs-attention/other',{completed:true})).status,400);
 assert.equal((await request(owner,'needs-attention/other',completion)).status,200);
 assert.equal((await request(one,'needs-attention/payments',{})).status,403);
 assert.equal((await request(admin,'needs-attention/inquiries',{})).status,403);
 assert.equal((await request(owner,'needs-attention/other',{})).status,200);
 coaches.saveUser(owner,{email:admin.email,name:'Elevated',role:'super_admin',expectedVersion:1});
 assert.equal((await request(admin,'needs-attention/registrations',{})).status,200);
 assert.equal((await request(admin,'needs-attention/other',{})).status,403);
 assert.equal((await request(admin,'needs-attention/other',completion)).status,403);
 assert.equal((await request(admin,'needs-attention/payments',completion)).status,200);
});

test('parent contact reads are limited to the assigned roster and select email only for administrative roles',async t=>{
 const {createFamilyLedger}=await import('../private-attendance/family-ledger.mjs');
 let links=[rid(50)];
 const reads=[];
 const ledger=createFamilyLedger(async(table,fields,ids)=>{
  reads.push({table,fields,ids});
  if(table==='players')return [{id:rid(4),fields:{Family:links,'Player status':'Active'}}];
  return [{id:rid(50),fields:{Phone:'604-555-0123',Email:'parent@example.test'}}];
 });
 const overview=async()=>({sessions:[{id:rid(1),players:[{playerId:rid(4)}]}]});
 const {owner,admin,one,two,request}=await setup(t,{ledger,overview});
 const payload={sessionId:rid(1),playerId:rid(4)};
 assert.equal((await request(two,'parent-contact',payload)).status,403);
 assert.equal((await request(one,'parent-contact',{...payload,playerId:rid(9)})).status,403);
 assert.equal((await request(one,'parent-contact',{...payload,includeEmail:true})).status,400);
 assert.equal(reads.length,0);
 assert.deepEqual(await (await request(one,'parent-contact',payload)).json(),{contact:{phone:'604-555-0123'}});
 assert.deepEqual(reads.at(-1).fields,['Phone']);
 for(const actor of [admin,owner]){
  assert.deepEqual(await (await request(actor,'parent-contact',payload)).json(),{contact:{phone:'604-555-0123',email:'parent@example.test'}});
 }
 links=[rid(50),rid(51)];
 assert.deepEqual(await (await request(admin,'parent-contact',payload)).json(),{contact:null});
 assert.equal(reads.at(-1).table,'players');
});

test('registration follow-up reports and manual checks require the signed-in owner',async t=>{
 const {owner,admin,one,coaches,request}=await setup(t);
 assert.equal((await request(admin,'family-followups')).status,403);
 coaches.saveUser(owner,{email:admin.email,name:'Super admin',role:'super_admin',expectedVersion:1});
 for(const actor of [admin,one])assert.equal((await request(actor,'family-followups',{})).status,403);
 assert.deepEqual(await (await request(owner,'family-followups')).json(),{preview:false});
 assert.deepEqual(await (await request(owner,'family-followups',{})).json(),{preview:true});
});

test('only a signed-in owner can submit a booking payment',async t=>{
 const calls=[];
 const {coaches,owner,one,admin,request}=await setup(t,{bookingPayments:async (op,payload)=>{calls.push([op,payload]);return {saved:true};}});
 coaches.saveUser(owner,{email:admin.email,name:'Test admin',role:'super_admin',expectedVersion:1});
 for(const actor of [one,admin])assert.equal((await request(actor,'booking-payment',{id:'test'})).status,403);
 assert.equal((await request(owner,'booking-payment')).status,405);assert.equal(calls.length,0);
 assert.equal((await request(owner,'booking-payment',{id:'test'})).status,200);
 assert.deepEqual(calls,[['record-booking-payment',{actor:owner.email,input:{id:'test'}}]]);
});
test('only owners can allocate a saved receipt, and confirmation refreshes balances and clears the pending marker',async t=>{
 const calls=[],refreshes=[];
 const sessionBooks=Object.assign(async()=>({rows:[]}),{invalidate:()=>refreshes.push('books')});
 const ledger={invalidateDirectory:()=>refreshes.push('family')};
 const {coaches,owner,one,admin,request}=await setup(t,{ledger,sessionBooks,bookingPayments:async(op,{input})=>{
  calls.push([op,input]);return op==='receipt-allocation-options'?{rows:[],unappliedCents:1000}:{saved:true,allocationSaved:true};
 }});
 const target={familyId:rid(20),receiptId:rid(80)};
 for(const actor of [one,admin])assert.equal((await request(actor,'receipt-allocation-options',target)).status,403);
 const options=await request(owner,'receipt-allocation-options',target);
 assert.equal(options.status,200);assert.equal((await options.json()).unappliedCents,1000);
 const command={id:require('node:crypto').randomUUID(),...target,unappliedCents:1000,items:[{bookingId:rid(30),dueCents:2000,applyCents:1000,timing:'advance'}]};
 assert.deepEqual(await (await request(owner,'booking-payment',command)).json(),{saved:true,allocationSaved:true});
 assert.deepEqual(calls,[['receipt-allocation-options',target],['record-booking-payment',command]]);
 assert.deepEqual(refreshes,['books','family']);assert.deepEqual(coaches.pendingPayments(owner),[]);
 const moveOptions={...target,fromBookingId:rid(31)};
 const move={...moveOptions,id:require('node:crypto').randomUUID(),fromCents:1000,items:command.items};
 assert.equal((await request(admin,'booking-payment',move)).status,403);
 assert.equal((await request(owner,'receipt-allocation-options',moveOptions)).status,200);
 assert.deepEqual(await (await request(owner,'booking-payment',move)).json(),{saved:true,allocationSaved:true});
 assert.deepEqual(calls.at(-1),['record-booking-payment',move]);
 assert.deepEqual(refreshes,['books','family','books','family']);
 const release={...moveOptions,id:require('node:crypto').randomUUID(),fromCents:1000,returnCents:650};
 assert.equal((await request(admin,'booking-payment',release)).status,403);
 assert.deepEqual(await (await request(owner,'booking-payment',release)).json(),{saved:true,allocationSaved:true});
 assert.deepEqual(calls.at(-1),['record-booking-payment',release]);assert.deepEqual(coaches.pendingPayments(owner),[]);
});
test('the owner can reopen a durable pending payment and recover the original submission by receipt ID',async t=>{
 const entered=Promise.withResolvers(),interrupted=Promise.withResolvers(),calls=[];
 const sessionBooks=Object.assign(async()=>({rows:[]}),{lastUnpaid:()=>null});
 const {owner,admin,coaches,request,handler,auth,store}=await setup(t,{sessionBooks,bookingPayments:async(op,{input}={})=>{
  if(op==='pending-booking-payments')return [];
  calls.push(input);
  if(calls.length===1){entered.resolve();await interrupted.promise;throw Error('connection interrupted');}
  return {saved:true,balanceSnapshot:{rows:[],checkedAt:45}};
 }});
 const command={id:require('node:crypto').randomUUID(),playerId:rid(22),method:'Cash',date:'2025-05-01',reference:'',items:[{bookingId:rid(30),applyCents:500,dueCents:1000}]};
 const submit=request(owner,'booking-payment',{...command,payerName:'Sample player'},{'X-Coach-Expected-Owing-Cents':'500'});await entered.promise;
 const open=async actor=>{
  const token=actor&&auth.createVerifiedSession(actor.email).token;
  return (await handler(new Request('https://attendance.starsoccer.ca/workspace/api/bootstrap',{headers:{
   'X-Coach-Desk':'full','X-Coach-Overview':'unpaid','X-Coach-Start':'balances-first',...(token?{cookie:'__Host-ss_staff='+token}:{})
  }}))).json();
 };
 const pending={id:command.id,playerId:command.playerId,name:'Sample player',expectedDueCents:500,resumeOnOpen:true};
 assert.deepEqual((await open(owner)).balanceSnapshot,{rows:[],pendingPayments:[pending]});
 assert.equal((await open(null)).balanceSnapshot,undefined);
 coaches.saveUser(owner,{email:admin.email,name:admin.name,role:'super_admin',expectedVersion:1});
 assert.equal((await open(admin)).balanceSnapshot,null);
 interrupted.resolve();assert.equal((await submit).ok,false);
 const [{createCoachStore}]=await mods;
 assert.deepEqual(createCoachStore({store,ownerEmail:owner.email,ownerName:owner.name}).pendingPayments(owner),[pending]);
 coaches.rememberPayment(owner,calls[0],'Sample player',0);
 assert.deepEqual(coaches.pendingPayments(owner),[pending],'retries keep the first estimate');
 assert.equal((await request(owner,'booking-payment',{...command,items:[{...command.items[0],applyCents:600}]})).status,409);
 assert.equal((await request(owner,'booking-payment',{...command,id:require('node:crypto').randomUUID()})).status,409);
 assert.equal((await request(owner,'booking-payment',{id:command.id},{'X-Coach-Expected-Owing-Cents':'1234'})).status,200);
 assert.deepEqual(calls,[command,command]);
 assert.deepEqual(coaches.pendingPayments(owner),[]);
});
test('pending payment estimates preserve zero and migrate older receipts with no estimate',async t=>{
 const legacy={id:'legacy-receipt',familyId:rid(1)};
 const {owner,coaches}=await setup(t,{beforeCoachStore(store){
  store.run('CREATE TABLE coach_pending_payments(id TEXT PRIMARY KEY,actor TEXT NOT NULL,payer TEXT NOT NULL,name TEXT NOT NULL,payload TEXT NOT NULL,awaiting_balance INTEGER NOT NULL DEFAULT 0,UNIQUE(actor,payer))');
  store.run('INSERT INTO coach_pending_payments(id,actor,payer,name,payload) VALUES(?,?,?,?,?)',legacy.id,'owner@example.test',legacy.familyId,'Legacy family',JSON.stringify(legacy));
 }});
 const old=coaches.pendingPayments(owner)[0];
 assert.deepEqual(old,{id:legacy.id,familyId:legacy.familyId,name:'Legacy family',resumeOnOpen:true});
 assert.deepEqual(coaches.rememberPayment(owner,{id:legacy.id},'Unknown',0),legacy);
 assert.deepEqual(coaches.pendingPayments(owner)[0],old);
 const settled={familyId:rid(2),id:'settling-receipt'};
 coaches.rememberPayment(owner,settled,'Settling family',0);
 const pendingEstimate=id=>coaches.pendingPayments(owner).find(row=>row.id===id)?.expectedDueCents;
 assert.equal(pendingEstimate(settled.id),0);
 for(const [i,estimate] of [null,-1,1.5,Number.MAX_SAFE_INTEGER+1].entries()){
  const payment={familyId:rid(3+i),id:'other-receipt-'+i};
  coaches.rememberPayment(owner,payment,'Other family',estimate);
  assert.equal(pendingEstimate(payment.id),undefined);
 }
 const allocation={familyId:rid(7),id:'allocate-existing',receiptId:rid(8)};
 coaches.rememberPayment(owner,allocation,'Family with credit',0);
 assert.equal(pendingEstimate(allocation.id),undefined);
});
test('a confirmed receipt remains recoverable until a fresh unpaid read checks its balance',async t=>{
 const oldRead=Promise.withResolvers(),started=Promise.withResolvers();let reads=0;
 const sessionBooks=async()=>{if(++reads===1){started.resolve();await oldRead.promise;}return {rows:[]};};
 const {owner,coaches,request,auth,handler}=await setup(t,{sessionBooks,bookingPayments:async op=>op==='pending-booking-payments'?[]:{saved:true}});
 const fresh=async()=>{
  const session=auth.createVerifiedSession(owner.email),origin='https://attendance.starsoccer.ca';
  return handler(new Request(origin+'/workspace/api/session-books',{method:'POST',headers:{origin,cookie:'__Host-ss_staff='+session.token,'content-type':'application/json','X-CSRF-Token':session.csrf,'X-Coach-Refresh':'unpaid'},body:'{"view":"unpaid"}'}));
 };
 const stale=fresh();await started.promise;
 const input={id:require('node:crypto').randomUUID(),familyId:rid(33),payerName:'Test Family',method:'Cash',date:'2025-05-01',reference:'',items:[{bookingId:rid(42),applyCents:1000,dueCents:1000}]};
 assert.equal((await request(owner,'booking-payment',input)).status,200);
 oldRead.resolve();await stale;assert.equal(coaches.pendingPayments(owner).length,1);
 await request(owner,'session-books',{view:'unpaid'});assert.equal(coaches.pendingPayments(owner).length,1);
 const checked=await fresh();
 assert.equal(checked.status,200);assert.deepEqual((await checked.json()).paymentBalances,[{id:input.id,remainingDueCents:0,paidInFull:true}]);
 assert.deepEqual(coaches.pendingPayments(owner),[]);
});
test('retrying a saved receipt returns only an Overview checked after the payment',async t=>{
 let last={checkedAt:10,rows:[{amountDue:25}]};
 const sessionBooks=Object.assign(async()=>{throw Error('The response should not wait for Books');},{
  lastUnpaid:()=>last,invalidate:({balanceSnapshot})=>{last=balanceSnapshot??null;}
 });
 const payer={familyId:rid(2)},receipt={...payer,receiptId:rid(15),payerName:'Verified family',amountCents:1250,
  date:'2026-11-20',method:'Cash',recordedAt:Date.parse('2026-11-21T14:00Z')};
 const paymentConfirmation={...receipt,remainingDueCents:0,paidInFull:true};
 const {owner,request}=await setup(t,{sessionBooks,bookingPayments:async()=>({saved:true,alreadySaved:true,confirmedAt:20,payer,paymentConfirmation})});
 const replay=async headers=> (await request(owner,'booking-payment',{id:'fixture-retry'},headers)).json();
 assert.deepEqual(await replay(),{saved:true,paymentConfirmation:receipt,balanceSnapshot:null});
 assert.equal(last,null);
 last={checkedAt:20,rows:[]};
 assert.deepEqual(await replay(),{saved:true,paymentConfirmation,balanceSnapshot:last});
 const other={scope:'session',status:'due',familyId:rid(3),bookingId:rid(4),amountDue:30};
 const sibling={...other,...payer,bookingId:rid(5),amountDue:8.25};
 last={checkedAt:25,rows:[other,sibling]};
 assert.deepEqual(await replay({'X-Coach-Payment-Balance':'payer'}),{saved:true,paymentConfirmation:{...receipt,remainingDueCents:825},
  payerBalance:{...payer,checkedAt:25,rows:[sibling]}});
 last={checkedAt:30,rows:[]};
 assert.deepEqual(await replay(),{saved:true,paymentConfirmation:{...receipt,remainingDueCents:0},balanceSnapshot:last});
});

test('phone receipts return just the confirmed payer and retain the full Overview for reloads',async t=>{
 const familyId=rid(3),playerId=rid(4),other=rid(5);
 const familyRow={familyId,playerId,bookingId:rid(6),amountDue:15};
 const playerRow={playerId,bookingId:rid(7),amountDue:10};
 const snapshot={rows:[familyRow,playerRow,{familyId:other,playerId,bookingId:rid(8),amountDue:35}],checkedAt:42};
 let written;
 const sessionBooks=Object.assign(async()=>{throw Error('unnecessary ledger refresh');},{
  invalidate:({balanceSnapshot})=>{written=balanceSnapshot;},lastUnpaid:()=>written
 });
 const paymentConfirmation={receiptId:rid(15),payerName:'Verified payer',amountCents:1000};
 const {owner,one,request}=await setup(t,{sessionBooks,bookingPayments:async()=>({saved:true,balanceSnapshot:snapshot,paymentConfirmation})});
 const submit=(actor,payer,headers)=>request(actor,'booking-payment',{id:require('node:crypto').randomUUID(),...payer,
  method:'Cash',date:'2025-05-01',reference:'',items:[{bookingId:rid(6),applyCents:1000,dueCents:2500}]},headers);
 const compact={'X-Coach-Payment-Balance':'payer'};
 for(const [payer,rows] of [[{familyId},[familyRow]],[{playerId},[playerRow]],[{familyId:rid(9)},[]]]){
  const r=await submit(owner,payer,compact);assert.equal(r.status,200);
  assert.deepEqual(await r.json(),{saved:true,paymentConfirmation,payerBalance:{...payer,rows,checkedAt:42}});
  assert.deepEqual(written,snapshot);
 }
 assert.equal((await submit(one,{familyId},compact)).status,403);
 assert.deepEqual(await (await submit(owner,{familyId})).json(),{saved:true,balanceSnapshot:snapshot,paymentConfirmation});
});

test('a Books read finishing after a payment rechecks the ledger before returning its balance',async t=>{
 const {createBooksReader}=await import('../private-attendance/session-books.mjs');
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const row={scope:'session',status:'due',amountDue:25,familyId:rid(3),bookingId:rid(6)};
 let amountDue=25,reads=0,stored;
 const sessionBooks=createBooksReader(async()=>{
  const result={rows:[{...row,amountDue}]};
  if(++reads===1){entered.resolve();await release.promise;}
  return result;
 },Date.now,{save:value=>{stored=value;},clear:()=>{stored=null;},read:()=>stored});
 const {owner,request}=await setup(t,{sessionBooks,bookingPayments:async op=>{
  if(op==='pending-booking-payments')return [];
  amountDue=15;
  return {saved:true,balanceSnapshot:{checkedAt:Date.now(),rows:[{...row,amountDue}]}};
 }});
 const previous=request(owner,'session-books',{view:'statement'},{'X-Coach-Balance':'family-'+row.familyId});
 await entered.promise;
 const save=await request(owner,'booking-payment',{id:require('node:crypto').randomUUID(),familyId:row.familyId,
  method:'Cash',date:'2025-05-01',reference:'',items:[{bookingId:row.bookingId,applyCents:1000,dueCents:2500}]});
 assert.equal(save.status,200);
 release.resolve();
 const statement=await (await previous).json();
 assert.equal(statement.rows[0].amountDue,15);assert.equal(stored.rows[0].amountDue,15);assert.equal(reads,2);
});

test('Overview opens with verified balances for finance users and reuses the saved summary',async t=>{
 const row={scope:'session',status:'due',amountDue:25,familyName:'Example',date:'2026-11-20',sessionLabel:'Friday training',contact:{phone:'private'}};
 let calls=0,snapshot=null;
 const sessionBooks=Object.assign(async()=>{calls++;return {rows:[row]};},{lastUnpaid:()=>snapshot});
 const {owner,one,auth,handler}=await setup(t,{sessionBooks,overview:async()=>({sessions:[]})});
 async function open(actor){
  const session=auth.createVerifiedSession(actor.email);
  const response=await handler(new Request('https://attendance.starsoccer.ca/workspace/api/bootstrap',{headers:{
   cookie:'__Host-ss_staff='+session.token,'X-Coach-Desk':'full','X-Coach-Overview':'unpaid'
  }}));
  assert.equal(response.status,200);
  return (await response.json()).desk;
 }
 assert.equal((await open(one)).unpaid,undefined);
 assert.equal(calls,0);
 const {unpaid}=await open(owner);
 assert.equal(unpaid.rows[0].amountDue,25);assert.equal(unpaid.rows[0].contact,undefined);
 assert.equal(unpaid.rows[0].date,'2026-11-20');assert.equal(unpaid.rows[0].sessionLabel,'Friday training');
 assert.equal(unpaid.refresh,false);assert.equal(calls,1);
 snapshot={rows:unpaid.rows,checkedAt:Date.now()-60000};
 assert.equal((await open(owner)).unpaid.refresh,true);assert.equal(calls,1);
});

test('finance sign-in can return balance snapshots before reading the roster',async t=>{
 let reads=0;
 const snapshot={rows:[],checkedAt:Date.now()};
 const sessionBooks=Object.assign(async()=>({rows:[]}),{lastUnpaid:()=>snapshot});
 const {owner,one,auth,handler}=await setup(t,{sessionBooks,overview:async()=>{reads++;return {sessions:[]};}});
 async function open(actor){
  const session=auth.createVerifiedSession(actor.email);
  const res=await handler(new Request('https://attendance.starsoccer.ca/workspace/api/bootstrap',{headers:{
   cookie:'__Host-ss_staff='+session.token,'X-Coach-Desk':'full','X-Coach-Overview':'unpaid','X-Coach-Start':'balances-first'
  }}));
  assert.equal(res.status,200);return res.json();
 }
 const finance=await open(owner);assert.equal(finance.paymentRecordingAvailable,false);assert.deepEqual(finance.balanceSnapshot,snapshot);assert.equal(reads,0);
 assert.equal(finance.desk,undefined);
 const coach=await open(one);assert.equal(coach.balanceSnapshot,undefined);assert.ok(coach.desk);assert.equal(reads,1);
});

test('session roster changes require the owner and an authenticated session',async t=>{
 const calls=[];
 const sessionRoster=async(operation,payload)=>{
  calls.push({operation,payload});
  return operation==='coach-roster-options'?{players:[],families:[],recurring:true,rate:30}:{saved:true,playerId:rid(22),added:1,recurring:false};
 };
 const {owner,one,admin,request}=await setup(t,{sessionRoster});
 for(const actor of [one,admin]){
  const denied=await request(actor,'session-roster/options',{sessionId:rid(1)});
  assert.equal(denied.status,403);
 }
 const options=await request(owner,'session-roster/options',{sessionId:rid(1)});
 assert.equal(options.status,200);assert.equal((await options.json()).rate,30);
 const saved=await request(owner,'session-roster/add',{id:'00000000-0000-4000-8000-000000000001',sessionId:rid(1),playerId:rid(22),mode:'dropin',rateCents:3000});
 assert.equal(saved.status,200);
 assert.deepEqual(calls.map(call=>call.operation),['coach-roster-options','coach-roster-add']);
 assert.equal(calls[1].payload.actor,owner.email);
});
test('Books retains owner review decisions and resurfaces changed discrepancies',async t=>{
 const row={scope:'booking',status:'review',bookingId:rid(70),reviewBalance:25,reviewReason:'Check receipt'};
 const {owner,admin,request}=await setup(t,{sessionBooks:async()=>({rows:[row]})});
 const read=async()=> (await (await request(owner,'session-books',{})).json()).rows;
 const [{reviewKey:key}]=await read();
 const decide=(actor,decision)=>request(actor,'books-review',{key,decision});
 assert.equal((await decide(admin,'Deleted')).status,403);
 assert.equal((await decide(owner,'Already handled')).status,200);
 assert.equal((await read())[0].status,'resolved');
 assert.equal((await decide(owner,'Deleted')).status,200);
 assert.deepEqual(await read(),[]);
 row.reviewBalance=35;
 assert.equal((await read())[0].status,'review');
 assert.equal((await decide(owner,'Deleted')).status,409);
});
test('pass visit preview and apply are owner-only and only a valid apply invalidates Books',async t=>{
 const eligible={scope:'session',weeklySession:true,attendanceId:rid(71),bookingType:'Drop-in',attendanceStatus:'Present',status:'due'};
 const calls=[],sessionBooks=async()=>({rows:[eligible,{...eligible,weeklySession:false},{...eligible,attendanceStatus:'Absent'}]});
 let refreshed=0;sessionBooks.invalidate=()=>refreshed++;
 const fixture=await setup(t,{sessionBooks,passVisits:async(action,input,actor)=>{
  calls.push([action,input,actor.role]);
  return action==='preview'?{attendanceId:input.attendanceId,options:[]}:{applied:true};
 }});
 const {one,admin,owner,request}=fixture,attendanceId=rid(71),target={attendanceId};
 const command={attendanceId,passId:rid(72),sourceAttendanceId:null,revision:'a'.repeat(64),commandId:'fixture_pass_visit_01'};
 assert.deepEqual((await (await request(owner,'session-books',{})).json()).rows.map(r=>!!r.canPreviewPassVisit),[true,false,false]);
 for(const actor of [one,admin]){
  assert.equal((await request(actor,'pass-visits/preview',target)).status,403);
  assert.equal((await request(actor,'pass-visits/apply',command)).status,403);
 }
 assert.equal((await request(owner,'pass-visits/preview',{attendanceId:'wrong'})).status,400);
 assert.equal((await request(owner,'pass-visits/apply',{...command,revision:null})).status,400);
 assert.equal((await request(owner,'pass-visits/apply',{...command,commandId:''})).status,400);
 assert.equal((await request(owner,'pass-visits/preview',target)).status,200);
 assert.equal(refreshed,0);
 assert.equal((await request(owner,'pass-visits/apply',command)).status,200);
 assert.equal(refreshed,1);
 assert.deepEqual(calls,[['preview',target,'owner'],['apply',command,'owner']]);
 const disabled=await setup(t,{sessionBooks});
 assert.equal((await disabled.request(disabled.owner,'pass-visits/preview',target)).status,404);
 assert(!(await (await disabled.request(disabled.owner,'session-books',{})).json()).rows.some(row=>row.canPreviewPassVisit));
});

test('Books outcome writes are owner-only and bound to the current eligible booking or visit',async t=>{
 const calls=[],bid=rid(66),visit=rid(67),rows=[{bookingId:bid,absenceOptions:[{id:visit}]}];
 const {owner,admin,request}=await setup(t,{sessionBooks:async()=>({rows}),bookOutcome:async(...args)=>calls.push(args)});
 const mark={bookingId:bid,decision:'Did not attend',attendanceId:visit};
 assert.equal((await request(admin,'books-outcome',mark)).status,403);
 assert.equal((await request(owner,'books-outcome',{...mark,attendanceId:rid(99)})).status,409);
 assert.equal((await request(owner,'books-outcome',{bookingId:bid,decision:'Cancelled'})).status,409);
 assert.equal((await request(owner,'books-outcome',mark)).status,200);
 rows[0]={bookingId:bid,canCancel:true};
 assert.equal((await request(owner,'books-outcome',{bookingId:bid,decision:'Cancelled'})).status,200);
 assert.deepEqual(calls,[['Did not attend',bid,visit],['Cancelled',bid,undefined]]);
});

test('Reports include saved history after the last live page, retaining category scope and partial results',async t=>{
 const calls=[],second='x'.repeat(43);
 let failHistory=false;
 const {auth,owner,handler}=await setup(t,{attention:async params=>{
  calls.push(params);
  if(params.history&&failHistory)throw Error('History temporarily unavailable');
  if(params.history)return {items:[{title:'Saved report'}],next:null};
  return {items:[],resolved:[],next:params.cursor?null:second};
 }});
 const origin='https://attendance.starsoccer.ca',session=auth.createVerifiedSession(owner.email);
 const read=async(payload,include=true)=>(await handler(new Request(origin+'/workspace/api/needs-attention/registrations',{
  method:'POST',headers:{origin,'Content-Type':'application/json',cookie:'__Host-ss_staff='+session.token,'X-CSRF-Token':session.csrf,...(include?{'X-Coach-Report-History':'first-page'}:{})},
  body:JSON.stringify(payload)
 }))).json();
 const first=await read({cursor:''});
 assert.equal(first.next,second);assert.equal(first.firstHistory,undefined);assert.equal(calls.length,1);
 const last=await read({cursor:second});
 assert.equal(last.firstHistory.items[0].title,'Saved report');
 assert.deepEqual(calls.at(-1),{kind:'registrations',allowOwnerApprovals:true,cursor:'',history:true});
 assert.equal((await read({cursor:second},false)).firstHistory,undefined);
 failHistory=true;assert.deepEqual(await read({cursor:second}),{items:[],resolved:[],next:null,firstHistory:null});
});
test('each coach login gets only its addressed inquiry, while owner gets both',async t=>{
 const {coachInquiryPage}=await import('../private-attendance/attention-inbox.mjs');
 const addresses=['evan@starsoccer.ca','valentinos@starsoccer.ca'];
 const subjects=['SS-81342','SS-81343'];
 const messages=addresses.map((value,i)=>({id:String(1000000000000000+i),labelIds:['INBOX'],internalDate:String(Date.now()),
   payload:{headers:[{name:'To',value},{name:'Subject',value:subjects[i]}]}}));
 const fixture={labels:{},ledger:{list:async()=>messages.map(m=>({fields:{Kind:'Question','Message ID':m.id}}))},
   read:async path=>path==='messages'?{messages}:messages.find(m=>path==='messages/'+m.id)};
 const {owner,coaches,request}=await setup(t,{attention:async payload=>{
   if(!payload.mailbox)return {items:messages.map(m=>({title:m.payload.headers[1].value}))};
   return coachInquiryPage(fixture,payload.mailbox);
 }});
 const path='needs-attention/inquiries';
 for(const [i,email] of ['evan.lycos@gmail.com','vdinglis@gmail.com'].entries()){
   coaches.saveUser(owner,{email,name:'Test coach',role:i?'super_admin':'admin'});
   const actor=coaches.actor(email);
   const response=await request(actor,path,{});assert.equal(response.status,200);
   const {items}=await response.json();assert.deepEqual(items.map(x=>x.title),[subjects[i]]);
   assert.equal(items[0].href,undefined);
   assert.equal((await request(actor,path,{mailbox:addresses[1-i]})).status,400);
   assert.equal((await request(actor,'needs-attention/other',{})).status,403);
   assert.equal((await request(actor,path,{completed:true,completionToken:'token'})).status,403);
 }
 assert.deepEqual((await (await request(owner,path,{})).json()).items.map(x=>x.title),subjects);
});
test('an inquiry link opens its exact message and only accepts reply text for the signed-in coach',async t=>{
 const calls=[];
 const {coaches,owner,request}=await setup(t,{attention:async payload=>{
  calls.push(payload);
  return payload.text?{sent:true}:{ready:true,mailbox:payload.mailbox,from:'Parent',recipient:'parent@example.test',subject:'Friday class',body:'Exact email'};
 }});
 const id='1a223cdb58c89023',path='coach-inquiry/'+id;
 for(const [email,alias] of [['evan.lycos@gmail.com','evan'],['vdinglis@gmail.com','valentinos']]){
  coaches.saveUser(owner,{email,name:alias,role:'admin'});
  const actor=coaches.actor(email);
  const opened=await request(actor,path);
  assert.equal(opened.status,200);
  const html=await opened.text();
  assert.match(html,/Exact email/);assert.ok(html.includes('Reply from '+alias+'@starsoccer.ca'));
  assert.match(opened.headers.get('cache-control'),/no-store/);
  assert.equal((await request(actor,path,{text:'Hello',mailbox:'other@example.test'})).status,400);
  assert.equal((await request(actor,path,{text:'Hello'})).status,200);
  assert.deepEqual(calls.at(-1),{action:'coach-message',mailbox:alias+'@starsoccer.ca',id,text:'Hello'});
 }
});
