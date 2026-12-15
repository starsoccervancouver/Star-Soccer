// End-to-end local Worker requests. Seed each dated seat only through a
// signed, public parent form. Both fictional stores and staff sessions are fresh.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {brand,provision,api,ok}=require('./starter-fixture.cjs');

const owner=(app,path,body)=>api(app,app.owner,path,body);
const desk=(app,session=app.owner)=>ok(api(app,session,'desk'));
const list=(app,p)=>ok(owner(app,'programmes/registrations',{id:p.id}));
const payments='programmes/payments',record='programmes/record-payment',remove='programmes/void-payment';
const mark='camp-attendance';
const booking=(p,row)=>({programmeId:p.id,bookingId:row.bookingId});
const charge=(ref,expectedVersion,amountCents,method)=>({
  ...ref,requestId:randomUUID(),expectedVersion,amountCents,method
});
const correction=(ref,expectedVersion,paymentId)=>({
  ...ref,requestId:randomUUID(),expectedVersion,paymentId,reason:'Entered on the wrong booking'
});
const attendance=(session,seat,status='Present',expectedVersion=0)=>({
  sessionId:session.id,playerId:seat.playerId,attendanceId:seat.attendanceId,
  status,expectedVersion,requestId:randomUUID()
});
const mailbox=app=>({
  jobs:app.store.all('SELECT * FROM camp_confirmation_jobs ORDER BY booking'),
  drafts:app.store.all('SELECT * FROM camp_confirmation_drafts ORDER BY booking')
});
function trainingDay(t) {
  // Both venues are on July 9 before the local start when the forms arrive.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2030-07-09T12:00:00Z')});
}
async function register(app,p,player) {
  const page=await (await app.fetch(new Request(p.url))).text();
  const ticket=/name="ticket" value="([^"]+)"/.exec(page)?.[1];
  assert(ticket);
  const fields={ticket,player,guardian:'Court Vale',email:'court@family.test',birthDate:'2020-06-01',consent:'yes'};
  const submit=()=>app.fetch(new Request(p.url,{method:'POST',headers:{
    origin:app.origin,'Content-Type':'application/x-www-form-urlencoded'
  },body:new URLSearchParams(fields)}));
  const response=await submit();
  assert.equal(response.status,200);
  assert.match(await response.text(),/data-outcome="confirmed"/);
  return submit;
}
async function fixture(t,slug) {
  const app=await provision(t,slug);
  const terms={title:'Meadow skills',description:'Passing and games',venue:'Meadow Field',timeZone:brand(slug).timeZone,
    dates:['2030-07-09','2030-07-11'],startTime:'15:00',endTime:'16:30',minAge:7,maxAge:12,priceCents:9050,capacity:8};
  const {programme:draft}=await ok(owner(app,'programmes/save',{requestId:randomUUID(),expectedVersion:0,terms}));
  const {programme:p}=await ok(owner(app,'programmes/publish',{id:draft.id,requestId:randomUUID(),expectedVersion:draft.version}));
  const repeat=await register(app,p,'Jamie Vale');
  const [row]=(await list(app,p)).registrations;
  const ref=booking(p,row);
  const [today,later]=(await desk(app)).sessions;
  const email='coach@'+slug+'.test';
  await ok(owner(app,'users/save',{email,role:'coach',name:'Field Coach'}));
  const coach=app.auth.createVerifiedSession(email);
  const assign=assigned=>ok(owner(app,'assign',{email,sessionId:today.id,assigned}));
  assert.equal((await desk(app,coach)).sessions.length,0);
  await assign(true);
  return {app,p,ref,coach,assign,today,later,repeat,slug};
}
async function denied(request,status) {
  const response=await request;
  assert.equal(response.status,status);
  // A random hexadecimal request ID can contain the four digits of the fee.
  // Exclude only a valid correlation ID. Inspect every other field and value.
  const {requestId,...error}=await response.json();
  if(requestId!==undefined)assert.match(requestId,/^[a-f0-9]{32}$/);
  assert.doesNotMatch(JSON.stringify(error),/Jamie Vale|Court Vale|@family|9050|bookingId|amountCents|recordedAt/);
}

test('assigned attendance and owner payment corrections survive retries without another confirmation on both sites',async t=>{
  trainingDay(t);
  for (const slug of ['pine','lake']) {
    const {app,p,ref,coach,today,later,repeat}=await fixture(t,slug);
    const initial=mailbox(app);
    assert.equal(initial.drafts.length,1);
    assert.equal(initial.jobs.length,1);
    const [date]=(await desk(app,coach)).sessions;
    assert.equal(date.id,today.id);
    assert.equal(date.attendanceOpen,true);
    assert.equal(later.attendanceOpen,false);
    const [seat]=date.players;
    assert.equal(seat.attendanceVersion,0);
    const present=attendance(date,seat);
    const saved=await ok(api(app,coach,mark,present));
    assert.deepEqual([saved.status,saved.version,saved.replay],['Present',1,false]);
    const first=charge(ref,0,2000,'cash');
    const partial=await ok(owner(app,record,first));
    assert.deepEqual([partial.paidCents,partial.dueCents,partial.version],[2000,7050,1]);
    app.restart();
    const retryChanges=app.storage.changes();
    assert.deepEqual(await ok(api(app,coach,mark,present)),{...saved,replay:true});
    assert.deepEqual(await ok(owner(app,record,first)),{...partial,replay:true});
    assert.equal(app.storage.changes(),retryChanges);
    const current=(await desk(app,coach)).sessions[0].players[0];
    assert.deepEqual([current.actualAttendance,current.attendanceVersion],['Present',1]);
    const second=charge(ref,1,7050,'e-transfer');
    const full=await ok(owner(app,record,second));
    assert.deepEqual(full.payments.map(r=>r.method),['e-transfer','cash']);
    assert.equal(full.dueCents,0);
    const absent=await ok(api(app,coach,mark,attendance(date,seat,'Absent',1)));
    assert.equal(absent.version,2);
    const cleared=await ok(api(app,coach,mark,attendance(date,seat,'Not marked',2)));
    assert.equal(cleared.version,3);
    assert.equal((await ok(api(app,coach,mark,present))).status,'Not marked');
    const summary=(await list(app,p)).registrations[0];
    assert.deepEqual(summary.balance,{paidCents:9050,dueCents:0,version:2});
    assert.equal(summary.confirmation,'draft');
    const voidFirst=correction(ref,2,partial.payments[0].id);
    const reopened=await ok(owner(app,remove,voidFirst));
    assert.deepEqual([reopened.paidCents,reopened.dueCents,reopened.version],[7050,2000,3]);
    assert.equal(reopened.payments.find(r=>r.id===voidFirst.paymentId).reason,voidFirst.reason);
    const fixed=await ok(owner(app,record,charge(ref,3,2000,'e-transfer')));
    app.restart();
    assert.deepEqual(await ok(owner(app,remove,voidFirst)),{...fixed,replay:true});
    assert.deepEqual(await ok(owner(app,record,second)),{...fixed,replay:true});
    assert.equal((await ok(owner(app,payments,ref))).dueCents,0);
    const latest=await desk(app,coach);
    assert.deepEqual(latest.sessions.map(s=>s.id),[today.id]);
    assert.equal(latest.sessions[0].players[0].attendanceVersion,3);
    assert.doesNotMatch(JSON.stringify(latest),/priceCents|amountCents|dueCents|paidCents|paymentId|bookingId|e-transfer|Court Vale|@family|Entered on/);
    const replay=await repeat();
    assert.equal(replay.status,200);
    assert.doesNotMatch(await replay.text(),/paidCents|dueCents|attendanceId|bookingId|e-transfer|Entered on|Court Vale/);
    assert.deepEqual(mailbox(app),initial);
    assert.deepEqual(app.store.all('PRAGMA foreign_key_check'),[]);
  }
});

test('assignment, owner role, CSRF and academy scope are enforced at the Worker, including replay',async t=>{
  trainingDay(t);
  const a=await fixture(t,'pine'), b=await fixture(t,'lake');
  for (const [local,other] of [[a,b],[b,a]]) {
    const {app,coach,today,later,assign,ref}=local;
    const present=attendance(today,today.players[0]);
    const otherSeat=attendance(other.today,other.today.players[0]);
    const future=attendance(later,later.players[0]);
    const first=charge(ref,0,2000,'cash');
    const receipt=(await ok(owner(app,record,first))).payments[0];
    const undo=correction(ref,1,receipt.id);
    const before=app.storage.changes();
    for (const [path,input] of [[payments,ref],[record,first],[remove,undo]]) {
      await denied(api(app,coach,path,input),403);
      await denied(api(app,app.owner,path,input,{'X-CSRF-Token':'invalid'}),403);
      await denied(api(app,other.app.owner,path,input),403);
      await denied(owner(app,path,{...input,bookingId:other.ref.bookingId}),404);
      await denied(owner(app,path,{...input,programmeId:other.ref.programmeId}),404);
    }
    await denied(api(app,coach,mark,future),403);
    await denied(owner(app,mark,future),409);
    await denied(api(app,coach,mark,present,{'X-CSRF-Token':'invalid'}),403);
    await denied(api(app,other.coach,mark,present),403);
    await denied(owner(app,mark,otherSeat),403);
    await denied(api(app,coach,mark,{...present,attendanceId:otherSeat.attendanceId}),404);
    await denied(api(app,coach,mark,{...present,playerId:otherSeat.playerId}),404);
    await denied(api(app,coach,mark,{...present,status:'Paid'}),400);
    await denied(owner(app,record,{...first,creditedPlayer:present.playerId}),400);
    await denied(owner(app,record,{...first,method:'wire'}),400);
    await denied(owner(app,record,{...first,amountCents:99}),409);
    assert.equal(app.storage.changes(),before);
    await ok(api(app,coach,mark,present));
    await assign(false);
    assert.equal((await desk(app,coach)).sessions.length,0);
    await denied(api(app,coach,mark,present),403);
    await denied(api(app,coach,mark,attendance(today,today.players[0],'Absent',1)),403);
    const corrected=await ok(owner(app,mark,attendance(today,today.players[0],'Absent',1)));
    assert.equal(corrected.version,2);
    await denied(owner(app,mark,attendance(today,today.players[0],'Present',1)),409);
    assert.equal((await ok(owner(app,payments,ref))).dueCents,7050);
    assert.equal(mailbox(app).drafts.length,1);
  }
});

test('an unfinished first draft reads its own booking payments once, without affecting sibling confirmations',async t=>{
  trainingDay(t);
  for (const slug of ['pine','lake']) {
    const {app,p}=await fixture(t,slug);
    const initial=mailbox(app);
    for (const [name,amount,status] of [
      ['Blair Vale',2000,'C$20.00 paid · C$70.50 remaining'],['Quinn Vale',9050,'Paid in full']
    ]) {
      app.storage.failOnce(/INSERT INTO camp_confirmation_drafts/);
      await register(app,p,name);
      const row=(await list(app,p)).registrations.find(r=>r.player===name);
      assert.equal(row.confirmation,'pending');
      const ref=booking(p,row),prior=mailbox(app);
      const saved=await ok(owner(app,record,charge(ref,0,amount,'cash')));
      assert.deepEqual(mailbox(app),prior);
      app.restart();
      await ok(owner(app,'programmes/retry-draft',ref));
      const {draft}=await ok(owner(app,'programmes/draft',ref));
      assert.equal(draft.paymentStatus,status);
      assert(draft.text.includes(name) && draft.text.includes(status));
      const checked=mailbox(app);
      assert.equal(checked.drafts.length,prior.drafts.length+1);
      await ok(owner(app,remove,correction(ref,1,saved.payments[0].id)));
      await ok(owner(app,record,charge(ref,2,9050,'e-transfer')));
      await ok(owner(app,'programmes/retry-draft',ref));
      assert.deepEqual(mailbox(app),checked);
    }
    const final=mailbox(app);
    assert.equal(final.drafts.length,3);
    assert.deepEqual(final.drafts.find(r=>r.booking===initial.drafts[0].booking),initial.drafts[0]);
  }
});

test('interrupted writes and two simultaneous saves never duplicate money, marks or drafts',async t=>{
  trainingDay(t);
  const {app,ref,coach,today}=await fixture(t,'pine');
  const present=attendance(today,today.players[0]);
  const first=charge(ref,0,4000,'cash');
  const initial=mailbox(app);
  for (const [who,path,input] of [[coach,mark,present],[app.owner,record,first]]) {
    app.storage.failOnce(/INSERT INTO ol_event/);
    const failed=await api(app,who,path,input);
    assert(failed.status>=500);
    app.restart();
  }
  assert.equal((await desk(app,coach)).sessions[0].players[0].actualAttendance,'Not marked');
  assert.equal((await ok(owner(app,payments,ref))).payments.length,0);
  const race=async (who,path,entries)=>{
    const results=await Promise.all(entries.map(input=>api(app,who,path,input)));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    return results.find(r=>r.ok).json();
  };
  const saved=await race(coach,mark,[present,attendance(today,today.players[0],'Absent')]);
  assert.equal(saved.version,1);
  const paid=await race(app.owner,record,[first,charge(ref,0,4000,'e-transfer')]);
  assert.equal(paid.paidCents,4000);
  assert.equal(paid.payments.length,1);
  const undo=correction(ref,1,paid.payments[0].id);
  const responses=await Promise.all([ok(owner(app,remove,undo)),ok(owner(app,remove,undo))]);
  assert.deepEqual(responses.map(r=>r.replay).sort(),[false,true]);
  const balance=await ok(owner(app,payments,ref));
  assert.deepEqual([balance.paidCents,balance.dueCents,balance.version],[0,9050,2]);
  assert.deepEqual(mailbox(app),initial);
});
