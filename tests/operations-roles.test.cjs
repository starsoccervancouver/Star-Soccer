// Exercise role boundaries through the same Worker, signed parent form,
// session authentication and private ledger used by the independent preview.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {brand,provision,api,ok,sessionInput}=require('./starter-fixture.cjs');

const roster='roster-options',attendance='camp-attendance',programmes='programmes';
const registrations='programmes/registrations',read='programmes/payments',write='programmes/record-payment';
const voidPayment='programmes/void-payment',draft='programmes/draft',retry='programmes/retry-draft';
const call=(app,actor,path,data)=>ok(api(app,actor,path,data));
const owner=(app,path,data)=>call(app,app.owner,path,data);
const receipt=(booking,expectedVersion=0)=>({...booking,requestId:randomUUID(),expectedVersion,amountCents:1750,method:'cash'});
const undo=(booking,paymentId)=>({...booking,paymentId,requestId:randomUUID(),expectedVersion:1,reason:'Duplicate entry'});
const guest=sessionId=>({sessionId,requestId:randomUUID(),name:'Taylor Hill',age:10});
const edit=(sessionId,{attendanceId,playerId},expectedVersion=0)=>({
  sessionId,attendanceId,playerId,expectedVersion,requestId:randomUUID()
});
const mark=(sessionId,seat,status='Present',version=0)=>({...edit(sessionId,seat,version),status});
function trainingDay(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2030-07-09T12:00:00Z')});
}
async function blocked(app,actor,path,body,status=403) {
  const result=await api(app,actor,path,body);
  assert.equal(result.status,status,path+' returned '+result.status);
  assert.doesNotMatch(await result.text(),/Vale|@family|paymentStatus|amountCents|priceCents|dueCents|recordedAt|C\$|enroll=/);
}
async function intake(app,p,birthDate,state) {
  const html=await (await app.fetch(new Request(p.url))).text();
  const ticket=/name="ticket" value="([^"]+)"/.exec(html)?.[1];
  assert(ticket);
  const response=await app.fetch(new Request(p.url,{method:'POST',headers:{
    origin:app.origin,'Content-Type':'application/x-www-form-urlencoded'
  },body:new URLSearchParams({
    ticket,guardian:'Morgan Vale',email:'morgan@family.test',player:'Alex Vale',birthDate,consent:'yes'
  })}));
  assert.equal(response.status,200);
  assert((await response.text()).includes('data-outcome="'+state+'"'));
}

async function fixture(t,slug) {
  const app=await provision(t,slug);
  const terms={title:'Meadow skills',description:'Footwork',venue:'Meadow Field',timeZone:brand(slug).timeZone,
    dates:['2030-07-09','2030-07-11'],startTime:'15:00',endTime:'16:30',minAge:7,maxAge:12,priceCents:9250,capacity:7};
  const {programme:saved}=await owner(app,'programmes/save',{requestId:randomUUID(),expectedVersion:0,terms});
  const {programme:p}=await owner(app,'programmes/publish',{requestId:randomUUID(),expectedVersion:saved.version,id:saved.id});
  await intake(app,p,'2020-07-07','confirmed');
  await intake(app,p,'2021-07-08','review');
  const {registrations:rows}=await owner(app,registrations,{id:p.id});
  const confirmed=rows.find(r=>r.status==='confirmed');
  const review=rows.find(r=>r.status==='review');
  const booking={programmeId:p.id,bookingId:confirmed.bookingId};
  const [today]= (await owner(app,'desk')).sessions;
  const sessionId=today.id,seat=today.players[0];
  const account=role=>({name:'Staff '+role,email:role+'@'+slug+'.test',role});
  async function provisionRole(role) {
    const profile=account(role);
    await owner(app,'users/save',profile);
    return app.auth.createVerifiedSession(profile.email);
  }
  const admin=await provisionRole('admin'),superAdmin=await provisionRole('super_admin');
  await owner(app,'users/save',account('coach'));
  return {app,p,confirmed,review,booking,sessionId,seat,account,admin,superAdmin};
}

function noPrivateFields(data,p) {
  const value=JSON.stringify(data);
  assert(!value.includes(p.token));
  assert.doesNotMatch(value,/"(?:token|url|priceCents|balance|paidCents|dueCents|amountCents|paymentStatus|confirmation|confirmationIssue|draftIssues)"\s*:|C\$92\.50/);
}
async function ownerControlsOnly(f,actor) {
  const {app,p,account,sessionId,review,booking}=f;
  const command={id:p.id,expectedVersion:p.version,requestId:randomUUID()};
  const coach=account('coach');
  const before=app.storage.changes();
  for (const [path,body] of [
    ['users'],['users/save',{...coach,role:'super_admin'}],['users/invite',{email:coach.email}],
    ['assign',{email:coach.email,sessionId,assigned:true}],['sessions/create',sessionInput()],
    ['programmes/save',{...command,terms:{...p.terms,title:'Altered'}}],
    ['programmes/preview',{id:p.id,expectedVersion:p.version}],['programmes/publish',command],
    ['programmes/withdraw',command],[retry,booking],
    ['programmes/resolve',{programmeId:p.id,id:review.id,decision:'accept'}],
    ['programmes/resolve',{programmeId:p.id,id:review.id,decision:'decline'}]
  ]) await blocked(app,actor,path,body);
  assert.equal(app.storage.changes(),before);
}

test('regular admins see both training dates, registrations and staff, without financial data or write access',async t=>{
  trainingDay(t);
  for (const slug of ['pine','lake']) {
    const f=await fixture(t,slug);
    const {app,p,admin,booking,sessionId,seat,account}=f;
    const saved=await owner(app,write,receipt(booking));
    const desk=await call(app,admin,'desk');
    assert.equal(desk.attendanceWritesEnabled,false);
    assert.deepEqual(desk.sessions.map(d=>d.date),p.terms.dates);
    for (const s of desk.sessions) assert.deepEqual(s.players.map(player=>player.name),['Alex Vale']);
    noPrivateFields(desk,p);
    const {coaches}=await call(app,admin,'coaching-team');
    assert(coaches.some(c=>c.email===account('coach').email));
    const options=await call(app,admin,roster,{sessionId});
    assert.deepEqual(options.people.map(person=>person.name),['Alex Vale']);
    noPrivateFields(options,p);
    const camps=await call(app,admin,programmes);
    assert.equal(camps.programmes.find(c=>c.id===p.id).terms.title,p.terms.title);
    noPrivateFields(camps,p);
    const list=await call(app,admin,registrations,{id:p.id});
    assert.deepEqual(list.registrations.map(r=>r.status).sort(),['confirmed','review']);
    for (const r of list.registrations) assert.equal(r.player,'Alex Vale');
    noPrivateFields(list,p);
    const before=app.storage.changes();
    for (const [path,input] of [
      [attendance,mark(sessionId,seat)],['roster-add',guest(sessionId)],
      ['roster-remove',edit(sessionId,seat)],['roster-restore',edit(sessionId,seat,1)],
      [draft,booking],[read,booking],[write,receipt(booking,1)],[voidPayment,undo(booking,saved.payments[0].id)],
      ['plans/save',{sessionId,expectedVersion:0,content:{focus:'Practice'}}],
      ['notes/save',{sessionId,playerId:seat.playerId,body:'Observation',category:'General'}],
      ['tasks/save',{sessionId,title:'Training task',status:'Open'}]
    ]) await blocked(app,admin,path,input);
    assert.equal(app.storage.changes(),before);
    await ownerControlsOnly(f,admin);
    assert.equal((await owner(app,read,booking)).payments.length,1);
  }
});

test('super admins can manage a dated roster, mark attendance, view drafts and record payments but only owners may void',async t=>{
  trainingDay(t);
  for (const slug of ['pine','lake']) {
    const f=await fixture(t,slug);
    const {app,p,superAdmin,booking,sessionId,seat}=f;
    await ownerControlsOnly(f,superAdmin);
    const act=(path,body)=>call(app,superAdmin,path,body);
    assert.equal((await act('desk')).attendanceWritesEnabled,true);
    const camp=(await act(programmes)).programmes.find(c=>c.id===p.id);
    assert.equal(camp.terms.priceCents,9250);
    assert(!('url' in camp || 'token' in camp));
    const {draft:original}=await act(draft,booking);
    assert.equal(original.to,'morgan@family.test');
    const before=await act(registrations,{id:p.id});
    const row=before.registrations.find(r=>r.status==='confirmed');
    assert.equal(row.priceCents,9250);
    assert.equal(row.balance.dueCents,9250);
    const add=guest(sessionId);
    await act('roster-add',add);
    const temp=(await act(roster,{sessionId})).people.find(person=>person.name===add.name);
    assert(temp);
    await act('roster-remove',edit(sessionId,temp));
    assert.equal((await act('desk')).sessions[0].players.length,1);
    await act('roster-restore',edit(sessionId,temp,1));
    assert.equal((await act('desk')).sessions[0].players.length,2);
    for (const [version,status] of ['Present','Absent','Not marked'].entries()) {
      const marked=await act(attendance,mark(sessionId,seat,status,version));
      assert.deepEqual([marked.status,marked.version],[status,version+1]);
    }
    const input=receipt(booking);
    const paid=await act(write,input);
    assert.equal(paid.dueCents,7500);
    assert.deepEqual(await act(write,input),{...paid,replay:true});
    assert.equal((await act(read,booking)).payments[0].id,paid.payments[0].id);
    await blocked(app,app.owner,write,input,409);
    const correction=undo(booking,paid.payments[0].id);
    await blocked(app,superAdmin,voidPayment,correction);
    const voided=await owner(app,voidPayment,correction);
    assert.equal(voided.dueCents,9250);
    await blocked(app,superAdmin,voidPayment,correction);
    assert.deepEqual((await act(draft,booking)).draft,original);
    assert.equal(app.store.get('SELECT count(*) AS n FROM camp_confirmation_drafts').n,1);
    for (const key of ['payment:'+input.requestId,'roster-edit:'+add.requestId]) {
      assert.equal(app.store.get('SELECT actor FROM ol_event WHERE key=?',key).actor,superAdmin.profile.email);
    }
  }
});

test('an owner downgrade or deactivation invalidates access immediately, including a pending body and old retries',async t=>{
  trainingDay(t);
  const a=await fixture(t,'pine'),b=await fixture(t,'lake');
  for (const [local,other] of [[a,b],[b,a]]) {
    const {app,superAdmin,account,booking,sessionId,seat}=local;
    await blocked(app,other.superAdmin,'desk',undefined,401);
    await blocked(app,superAdmin,read,other.booking,404);
    const original=receipt(booking);
    await call(app,superAdmin,write,original);
    const profile=account('super_admin');
    const invite=await owner(app,'users/invite',{email:profile.email});
    const browser='b'.repeat(43),token=new URL(invite.url).hash.slice(8);
    const {challengeId}=await app.auth.registrationOptions({browser,token});
    // Hold a payment request between session authentication and its commit.
    // The owner changes that staff member's role while the body is in flight.
    let finish;
    const body=new ReadableStream({start(controller){finish=()=>{
      controller.enqueue(new TextEncoder().encode(JSON.stringify(receipt(booking,1))));
      controller.close();
    };}});
    const inFlight=app.request(write,{method:'POST',duplex:'half',body,headers:{
      origin:app.origin,'Content-Type':'application/json',Cookie:'__Host-ss_staff='+superAdmin.token,
      'X-CSRF-Token':superAdmin.csrf
    }});
    await owner(app,'users/save',{...profile,role:'admin',expectedVersion:superAdmin.profile.sessionVersion});
    finish();
    const rejected=await inFlight;
    assert([401,403].includes(rejected.status));
    await assert.rejects(app.auth.registrationOptions({browser,token}),/INVITE_EXPIRED/);
    await assert.rejects(app.auth.verifyRegistration({browser,challengeId,response:{}}),/SIGN_IN_EXPIRED/);
    await blocked(app,superAdmin,'desk',undefined,401);
    await blocked(app,superAdmin,write,original);
    const restricted=app.auth.createVerifiedSession(profile.email);
    await blocked(app,restricted,write,original);
    await blocked(app,restricted,attendance,mark(sessionId,seat));
    await blocked(app,restricted,draft,booking);
    const entries=await call(app,restricted,registrations,{id:local.p.id});
    noPrivateFields(entries,local.p);
    await owner(app,'users/save',{...profile,role:'admin',active:false,expectedVersion:restricted.profile.sessionVersion});
    app.restart();
    await blocked(app,restricted,'desk',undefined,401);
    await blocked(app,restricted,roster,{sessionId});
    assert.equal((await owner(app,read,booking)).payments.length,1);
  }
});
