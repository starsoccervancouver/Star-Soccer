const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {brand,settings,localStorage,sessionInput}=require('./starter-fixture.cjs');

async function fixture(t,slug='pine',venueZone=brand(slug).timeZone) {
  const {initializeNativeStarter}=await import('../private-attendance/native-starter.mjs');
  const {durableSqliteStore}=await import('../private-attendance/cloudflare/storage.mjs');
  const club=brand(slug), env=settings(slug), storage=localStorage(), store=durableSqliteStore(storage);
  t.after(storage.close);
  let now=new Date('2030-06-12T00:00:00Z');
  const start=()=>initializeNativeStarter({store,clock:()=>now,clubId:env.CLUB_ID,clubSite:club.siteUrl,
    origin:env.COACH_ORIGIN,ownerEmail:env.COACH_OWNER_EMAIL,ownerName:env.COACH_OWNER_NAME,
    timeZone:club.timeZone,confirmationClub:club});
  const desk=start(), owner=desk.coaches.actor(env.COACH_OWNER_EMAIL);
  const terms={title:'Meadow camp',description:'Short passes and moving into space.',dates:['2030-07-09','2030-07-11'],
    startTime:'10:00',endTime:'11:00',venue:'Meadow Field',timeZone:venueZone,minAge:8,maxAge:12,capacity:4,priceCents:9050};
  const draft=desk.programmes.save(owner,{terms,expectedVersion:0,requestId:randomUUID()}).programme;
  const camp=desk.programmes.publish(owner,{id:draft.id,expectedVersion:draft.version,requestId:randomUUID()}).programme;
  for (const player of ['Jamie Reed','Taylor Reed']) {
    const registration=desk.registrations.submit(camp.token,{
      requestId:randomUUID(),version:camp.version,guardian:'Drew Reed',email:'drew@'+slug+'.test',
      player,birthDate:'2020-07-01',consent:'yes'
    });
    assert.equal(registration.status,'confirmed');
  }
  now=new Date('2030-07-09T16:00:00Z');
  const [day,other]=desk.roster(owner).sessions;
  const user={email:'staff@'+slug+'.test',name:'Pitch Coach',role:'coach'};
  desk.coaches.saveUser(owner,user);
  const coach=desk.coaches.actor(user.email);
  const assign=(assigned,row=day)=>desk.coaches.assign(owner,{email:coach.email,sessionId:row.id,assigned});
  assign(true);
  return {...desk,start,storage,store,owner,day,other,coach,user,assign,setTime:at=>{now=new Date(at);}};
}
const command=(day,status='Present',version=0,player=day.players[0])=>({
  requestId:randomUUID(),sessionId:day.id,attendanceId:player.attendanceId,
  playerId:player.playerId,expectedVersion:version,status
});
const history=store=>store.all("SELECT actor,action,record,payload FROM ol_event WHERE key GLOB 'camp-attendance:*' ORDER BY rowid");
const snapshot=store=>['camp_bookings','camp_roster','camp_confirmation_jobs','camp_confirmation_drafts','ol_money','ol_finance']
  .map(table=>store.all('SELECT * FROM '+table+' ORDER BY rowid'));

test('both clubs mark, correct and clear one dated seat without affecting bookings, drafts or other dates',async t=>{
  for (const slug of ['pine','lake']) {
    const {day,attendance,owner,coach,store,storage,start}=await fixture(t,slug);
    assert.equal(day.attendanceOpen,true);
    assert.equal(day.players[0].attendanceVersion,0);
    const before=snapshot(store);
    assert.equal(before[3].length,2);
    const input=command(day);
    const saved=attendance.mark(coach,input);
    assert.equal(saved.version,1);
    assert.equal(saved.status,'Present');
    assert.equal(saved.replay,false);
    const resumed=start(), writes=storage.changes();
    assert.deepEqual(resumed.attendance.mark(coach,input),{...saved,replay:true});
    assert.equal(storage.changes(),writes);
    const [assigned]=resumed.roster(coach).sessions;
    assert.equal(assigned.players[0].actualAttendance,'Present');
    assert.equal(assigned.players[0].updatedAt,saved.updatedAt);
    assert.equal(assigned.players[0].attendanceVersion,1);
    assert.equal(assigned.players[1].actualAttendance,'Not marked');
    assert.equal(resumed.roster(owner).sessions[1].players[0].actualAttendance,'Not marked');
    assert.doesNotMatch(JSON.stringify(assigned),/@|Drew Reed|priceCents|payment|confirmation/i);
    assert.equal(resumed.attendance.mark(owner,command(day,'Absent',1)).version,2);
    assert.equal(resumed.attendance.mark(coach,command(day,'Not marked',2)).version,3);
    const latest=start(), stale=latest.attendance.mark(coach,input);
    assert.equal(stale.replay,true);
    assert.equal(stale.status,'Not marked');
    assert.equal(stale.version,3);
    const current=latest.roster(owner).sessions[0].players[0];
    assert.equal(current.actualAttendance,'Not marked');
    assert.equal(current.attendanceVersion,3);
    const events=history(store);
    assert.deepEqual(events.map(e=>e.actor),[coach.email,owner.email,coach.email]);
    assert.deepEqual(events.map(e=>JSON.parse(e.payload).previous),['Not marked','Present','Absent']);
    assert.deepEqual(events.map(e=>JSON.parse(e.payload).status),['Present','Absent','Not marked']);
    assert.deepEqual(events.map(e=>e.record),Array(3).fill(input.attendanceId));
    assert.equal(latest.coaches.audit(owner).filter(e=>e.action.startsWith('attendance-')).length,3);
    assert.deepEqual(snapshot(store),before);
    assert.deepEqual(store.all('PRAGMA foreign_key_check'),[]);
  }
});

test('marks require the active account, assignment and exact club, roster, date, seat and player, even on replay',async t=>{
  const {day,other,coach,owner,user,coaches,store,storage,assign,attendance}=await fixture(t);
  const foreign=await fixture(t,'lake'), input=command(day);
  const before=storage.changes();
  const mark=(actor,patch={})=>attendance.mark(actor,{...input,...patch});
  assert.throws(()=>mark(foreign.owner),{code:'ACCOUNT_NOT_ACTIVE'});
  assert.throws(()=>mark(owner,command(foreign.day)),{code:'ACCESS_DENIED'});
  assert.throws(()=>mark({...coach,role:'owner'},command(other)),{code:'ACCESS_DENIED'});
  for (const patch of [{playerId:day.players[1].playerId},{attendanceId:other.players[0].attendanceId},
    {attendanceId:foreign.day.players[0].attendanceId},{sessionId:other.id},{playerId:foreign.day.players[0].playerId}])
    assert.throws(()=>mark(owner,patch),{code:'ATTENDANCE_NOT_FOUND'});
  for (const patch of [{status:'Paid'},{requestId:'fake'},{expectedVersion:1.5},{expectedVersion:-1},
    {sessionId:null},{playerId:undefined},{attendanceId:123},{bookingId:'not-allowed'},{amountCents:100}])
    assert.throws(()=>mark(owner,patch),{code:'INVALID_ATTENDANCE_CHANGE'});
  assert.equal(storage.changes(),before);
  mark(coach);
  assign(false);
  assert.throws(()=>mark(coach),{code:'ACCESS_DENIED'});
  assign(true);
  coaches.saveUser(owner,{...user,active:false,expectedVersion:1});
  assert.throws(()=>mark(coach),{code:'ACCOUNT_NOT_ACTIVE'});
  coaches.saveUser(owner,{...user,active:true,expectedVersion:2});
  assert.throws(()=>mark(coach),{code:'ACCESS_DENIED'});
  store.run("UPDATE ol_record SET status='Cancelled' WHERE source_id=?",day.id);
  assert.throws(()=>mark(owner,command(day,'Absent',1)),{code:'ATTENDANCE_NOT_FOUND'});
  assert.equal(history(store).length,1);
});

test('attendance opens at venue midnight and can be corrected after the session ends',async t=>{
  const {setTime,day,other,attendance,coach,owner,roster,storage}=await fixture(t,'lake','America/Edmonton');
  setTime('2030-07-09T05:59:59.999Z');
  assert.equal(roster(coach).sessions[0].attendanceOpen,false);
  const input=command(day), before=storage.changes();
  assert.throws(()=>attendance.mark(coach,input),{code:'ATTENDANCE_NOT_OPEN'});
  assert.equal(storage.changes(),before);
  setTime('2030-07-09T06:00:00Z');
  assert.equal(roster(coach).sessions[0].attendanceOpen,true);
  assert.equal(attendance.mark(coach,input).status,'Present');
  assert.throws(()=>attendance.mark(owner,command(other)),{code:'ATTENDANCE_NOT_OPEN'});
  setTime('2030-08-02T00:00:00Z');
  assert.equal(attendance.mark(owner,command(day,'Absent',1)).status,'Absent');
  assert.equal(roster(owner).sessions[1].players[0].attendanceVersion,0);
});

test('an interrupted transaction rolls back both the mark and history, and stale or reused commands cannot overwrite corrections',async t=>{
  const {day,storage,owner,store,coach,start,attendance}=await fixture(t);
  const input=command(day);
  for (const fault of [/INSERT INTO desk_attendance/,/INSERT INTO ol_event/,/INSERT INTO coach_audit/]) {
    storage.failOnce(fault);
    assert.throws(()=>attendance.mark(coach,input),/Simulated interruption/);
    assert.deepEqual(store.all('SELECT * FROM desk_attendance'),[]);
    assert.deepEqual(history(store),[]);
  }
  const resumed=start();
  assert.equal(resumed.attendance.mark(coach,input).version,1);
  const before=storage.changes();
  assert.throws(()=>attendance.mark(owner,command(day,'Absent')),{code:'ATTENDANCE_CHANGED'});
  assert.throws(()=>attendance.mark(coach,{...input,status:'Absent'}),{code:'ATTENDANCE_REQUEST_REUSED'});
  assert.throws(()=>attendance.mark(owner,input),{code:'ATTENDANCE_REQUEST_REUSED'});
  assert.equal(storage.changes(),before);
  assert.equal(history(store).length,1);
  store.run('DROP TABLE desk_attendance');
  assert.throws(start,/CLUB_STORE_MISMATCH/);
});

test('private session additions can be marked, removal blocks stale commands and restore preserves marks',async t=>{
  const {day,owner,coach,assign,store,rosterEditor,attendance,roster,createSession}=await fixture(t);
  const {session}=createSession(owner,sessionInput());
  assign(true,session);
  const before=snapshot(store);
  rosterEditor.add(owner,{requestId:randomUUID(),sessionId:session.id,name:'Drew Lane',age:10});
  const added=roster(coach).sessions.find(s=>s.id===session.id);
  for (const row of [added,day]) {
    const first=command(row);
    attendance.mark(coach,first);
    const {sessionId,playerId,attendanceId}=first;
    const ref={sessionId,playerId,attendanceId};
    rosterEditor.remove(owner,{...ref,requestId:randomUUID(),expectedVersion:0});
    assert.throws(()=>attendance.mark(coach,first),{code:'ATTENDANCE_NOT_FOUND'});
    assert.throws(()=>attendance.mark(owner,command(row,'Absent',1)),{code:'ATTENDANCE_NOT_FOUND'});
    rosterEditor.restore(owner,{...ref,requestId:randomUUID(),expectedVersion:1});
    const restored=roster(coach).sessions.find(s=>s.id===row.id).players.find(p=>p.attendanceId===attendanceId);
    assert.equal(restored.actualAttendance,'Present');
    assert.equal(restored.attendanceVersion,1);
  }
  assert.deepEqual(snapshot(store),before);
});
