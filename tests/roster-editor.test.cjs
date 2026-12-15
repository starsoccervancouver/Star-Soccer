// Exercise server-side permissions and roster membership through signed
// Worker requests. Both academies use empty, isolated, local SQLite stores.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {randomUUID}=require('node:crypto');
const {api,ok,provision,sessionInput}=require('./starter-fixture.cjs');

const family={guardian:'Jay Rose',player:'Sam Rose',birthDate:'2020-03-01',email:'jay@rose.test',consent:'yes'};
const owner=(app,route,body)=>api(app,app.owner,route,body);
const options=(app,sessionId)=>ok(owner(app,'roster-options',{sessionId}));
const add=(sessionId,name='Guest Lane',age=11)=>({sessionId,requestId:randomUUID(),name,age});
const change=(sessionId,{playerId,attendanceId,version})=>({sessionId,playerId,attendanceId,expectedVersion:version,requestId:randomUUID()});
const desk=async (app,user=app.owner)=>(await ok(api(app,user,'desk'))).sessions;
const registration=(app,camp)=>ok(owner(app,'programmes/registrations',{id:camp.id}));
const records=app=>['camp_bookings','camp_roster','camp_confirmation_jobs','camp_confirmation_drafts',
  'booking_payments','booking_payment_voids'].map(table=>app.store.all('SELECT * FROM '+table+' ORDER BY rowid'));
const privateSession=async (app,capacity=2)=>(await ok(owner(app,'sessions/create',{
  ...sessionInput(),date:'2025-07-09',capacity
}))).session.id;
async function publish(app,capacity=3) {
  const terms={title:'Footwork',description:'Small group drills',dates:['2030-08-03','2030-08-05'],venue:'East Field',
    timeZone:'UTC',startTime:'09:00',endTime:'12:00',minAge:8,maxAge:13,priceCents:10450,capacity};
  const {programme:d}=await ok(owner(app,'programmes/save',{requestId:randomUUID(),expectedVersion:0,terms}));
  return (await ok(owner(app,'programmes/publish',{requestId:randomUUID(),id:d.id,expectedVersion:d.version}))).programme;
}
async function form(app,camp,values={}) {
  const html=await (await app.fetch(new Request(camp.url))).text();
  const ticket=/name="ticket" value="([^"]+)"/.exec(html)?.[1];
  assert(ticket);
  return {...family,...values,ticket};
}
async function register(app,camp,fields,state='confirmed') {
  const r=await app.fetch(new Request(camp.url,{method:'POST',
    headers:{origin:app.origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)}));
  assert.equal(r.status,state==='full'?409:200);
  assert((await r.text()).includes('data-outcome="'+state+'"'));
}

for (const slug of ['pine','lake']) {
  test(slug+' owner manages a dated guest while only the assigned coach can see and mark that date',async t=>{
    const app=await provision(t,slug),sessionId=await privateSession(app);
    const email='coach@'+slug+'.test';
    await ok(owner(app,'users/save',{email,name:'Field Coach',role:'coach'}));
    const staff=app.auth.createVerifiedSession(email);
    const baseline=records(app);
    const guest=add(sessionId,'  Alex   Lane  ');
    app.storage.failOnce(/INSERT INTO ol_event/);
    assert.equal((await owner(app,'roster-add',guest)).status,503);
    assert.deepEqual((await options(app,sessionId)).people,[]);
    assert.deepEqual(await ok(owner(app,'roster-add',guest)),{saved:true,replay:false});
    app.restart();
    const writes=app.storage.changes();
    assert.deepEqual(await ok(owner(app,'roster-add',guest)),{saved:true,replay:true});
    assert.equal((await owner(app,'roster-add',{...guest,age:10})).status,409);
    assert.equal((await owner(app,'roster-add',add(sessionId,'alex LANE'))).status,409);
    assert.equal(app.storage.changes(),writes);
    const current=await options(app,sessionId);
    assert.equal(current.people.length,1);
    assert.equal(current.people[0].name,'Alex Lane');
    assert.equal(current.people[0].booked,0);
    const remove=change(sessionId,current.people[0]),restore={...remove,requestId:randomUUID(),expectedVersion:1};
    assert.deepEqual(await desk(app,staff),[]);
    await ok(owner(app,'assign',{email,sessionId,assigned:true}));
    for (const [route,body] of [['roster-options',{sessionId}],['roster-add',guest],['roster-remove',remove],['roster-restore',restore]]) {
      assert.equal((await api(app,staff,route,body)).status,403);
      assert.equal((await api(app,app.owner,route,body,{'X-CSRF-Token':'invalid'})).status,403);
    }
    const [visible]=await desk(app,staff);
    assert.equal(visible.players[0].name,'Alex Lane');
    assert.equal(visible.capacityUsed,1);
    assert.doesNotMatch(JSON.stringify(visible),/guardian|@|bookingId|paidCents|priceCents/);
    const {playerId,attendanceId}=remove;
    const mark={requestId:randomUUID(),sessionId,playerId,attendanceId,status:'Present',expectedVersion:0};
    await ok(api(app,staff,'camp-attendance',mark));
    await ok(owner(app,'roster-remove',remove));
    app.restart();
    assert((await ok(owner(app,'roster-remove',remove))).replay);
    assert.equal((await options(app,sessionId)).people[0].removed,1);
    assert.equal((await desk(app,staff))[0].players.length,0);
    assert.equal((await desk(app))[0].capacityUsed,0);
    assert.equal((await api(app,staff,'camp-attendance',mark)).status,404);
    assert.equal((await owner(app,'roster-restore',{...restore,expectedVersion:0})).status,409);
    await ok(owner(app,'roster-restore',restore));
    app.restart();
    assert((await ok(owner(app,'roster-restore',restore))).replay);
    assert((await ok(owner(app,'roster-remove',remove))).replay);
    const [restored]=(await desk(app,staff))[0].players;
    assert.equal(restored.actualAttendance,'Present');
    assert.equal(restored.attendanceId,attendanceId);
    assert.equal((await options(app,sessionId)).people[0].version,2);
    assert.equal((await owner(app,'roster-remove',{...remove,requestId:randomUUID()})).status,409);
    await ok(owner(app,'assign',{email,sessionId,assigned:false}));
    assert.deepEqual(await desk(app,staff),[]);
    assert.equal((await api(app,staff,'camp-attendance',mark)).status,403);
    assert.deepEqual(records(app),baseline);
  });

  test(slug+' keeps the accepted booking, payment, original draft and other date when a seat is removed or restored',async t=>{
    const app=await provision(t,slug),camp=await publish(app,1);
    await register(app,camp,await form(app,camp));
    const [one,two]=await desk(app);
    const [r]=(await registration(app,camp)).registrations;
    const ref={programmeId:camp.id,bookingId:r.bookingId};
    await ok(owner(app,'programmes/record-payment',{...ref,requestId:randomUUID(),method:'cash',amountCents:3000,expectedVersion:0}));
    const baseline=records(app);
    const [booked]=(await options(app,one.id)).people;
    assert.equal(booked.booked,1);
    assert.equal((await owner(app,'roster-remove',change(two.id,booked))).status,404);
    const remove=change(one.id,booked);
    await ok(owner(app,'roster-remove',remove));
    assert.deepEqual((await desk(app)).map(s=>s.players.length),[0,1]);
    assert.equal((await desk(app))[1].players[0].playerId,booked.playerId);
    assert.doesNotMatch(await (await app.fetch(new Request(camp.url))).text(),/<form\b/);
    await ok(owner(app,'roster-add',add(one.id)));
    const restore=change(one.id,(await options(app,one.id)).people.find(p=>p.booked));
    assert.equal((await owner(app,'roster-restore',restore)).status,409);
    const guest=(await options(app,one.id)).people.find(p=>!p.booked);
    await ok(owner(app,'roster-remove',change(one.id,guest)));
    await ok(owner(app,'roster-restore',restore));
    const latest=(await registration(app,camp)).registrations;
    assert.equal(latest.length,1);
    assert.equal(latest[0].bookingId,r.bookingId);
    assert.equal(latest[0].priceCents,10450);
    assert.equal(latest[0].balance.paidCents,3000);
    assert.equal(latest[0].balance.dueCents,7450);
    assert.deepEqual((await desk(app)).map(s=>s.players.map(p=>p.attendanceId)),[[booked.attendanceId],[two.players[0].attendanceId]]);
    assert.deepEqual(records(app),baseline);
  });
}

test('owner directory can add a registered child to a different date only in its own academy',async t=>{
  const a=await provision(t,'pine'),b=await provision(t,'lake');
  const camp=await publish(a);
  await register(a,camp,await form(a,camp));
  const own=await privateSession(a),foreign=await privateSession(b);
  const {choices}=await options(a,own);
  assert.equal(choices.length,1);
  assert.deepEqual(Object.keys(choices[0]).sort(),['age','name','playerId']);
  const {playerId}=choices[0];
  assert.equal(choices[0].name,family.player);
  const input={requestId:randomUUID(),sessionId:own,playerId};
  assert.deepEqual((await options(b,foreign)).choices,[]);
  assert.equal((await owner(b,'roster-options',{sessionId:own})).status,404);
  assert.equal((await owner(b,'roster-add',{...input,sessionId:foreign})).status,404);
  assert.equal((await owner(a,'roster-add',{...input,name:family.player,age:10})).status,400);
  const baseline=records(a);
  await ok(owner(a,'roster-add',input));
  const {people,choices:remaining}=await options(a,own);
  assert.deepEqual(remaining,[]);
  assert.equal(people[0].playerId,playerId);
  assert.equal(people[0].booked,0);
  assert.equal((await owner(a,'roster-add',{...input,requestId:randomUUID()})).status,409);
  const remove=change(own,people[0]);
  assert.equal((await owner(b,'roster-remove',{...remove,sessionId:foreign})).status,404);
  await ok(owner(a,'roster-remove',remove));
  assert.deepEqual((await options(a,own)).choices,[]);
  assert.deepEqual(records(a),baseline);
  assert.deepEqual(records(b),[[],[],[],[],[],[]]);
});

test('a manual place on one published day blocks full-package intake and protects that date',async t=>{
  const app=await provision(t,'pine'),camp=await publish(app,1);
  const [day]=await desk(app);
  const claim=await form(app,camp);
  const [one,two]=await Promise.all(['Ajay Lane','Sky Lake'].map(name=>owner(app,'roster-add',add(day.id,name))));
  assert.deepEqual([one.status,two.status].sort(),[200,409]);
  assert.deepEqual((await desk(app)).map(s=>s.capacityUsed),[1,0]);
  const page=await (await app.fetch(new Request(camp.url))).text();
  assert.doesNotMatch(page,/<form\b|Ajay Lane|Sky Lake/);
  await register(app,camp,claim,'full');
  const {programme}=await ok(owner(app,'programmes/save',{requestId:randomUUID(),id:camp.id,expectedVersion:camp.version,
    terms:{...camp.terms,dates:[camp.terms.dates[1]]}}));
  assert.equal((await owner(app,'programmes/publish',{requestId:randomUUID(),id:camp.id,expectedVersion:programme.version})).status,409);
  assert.deepEqual(records(app),[[],[],[],[],[],[]]);
  const [guest]=(await options(app,day.id)).people;
  await ok(owner(app,'roster-remove',change(day.id,guest)));
  await register(app,camp,claim);
  assert.equal((await owner(app,'roster-restore',change(day.id,{...guest,version:1}))).status,409);
  assert.deepEqual((await desk(app)).map(s=>s.capacityUsed),[1,1]);
  assert.deepEqual(records(app).map(rows=>rows.length),[1,2,1,1,0,0]);
});

test('a guest match waits for explicit review and the removed manual entry cannot duplicate the accepted child',async t=>{
  const app=await provision(t,'lake'),camp=await publish(app);
  const [,day]=await desk(app);
  await ok(owner(app,'roster-add',add(day.id,'SAM  ROSE',10)));
  const [guest]=(await options(app,day.id)).people;
  const claim=await form(app,camp);
  await register(app,camp,claim,'review');
  const [pending]=(await registration(app,camp)).registrations;
  assert.equal(pending.blocked,true);
  const decision={programmeId:camp.id,id:pending.id,decision:'accept'};
  assert.equal((await owner(app,'programmes/resolve',decision)).status,409);
  assert.deepEqual(records(app),[[],[],[],[],[],[]]);
  await ok(owner(app,'roster-remove',change(day.id,guest)));
  assert.equal((await registration(app,camp)).registrations[0].blocked,false);
  await ok(owner(app,'programmes/resolve',decision));
  await register(app,camp,claim);
  assert.deepEqual((await desk(app)).map(s=>s.players.map(p=>p.name)),[[family.player],[family.player]]);
  assert.equal((await owner(app,'roster-restore',change(day.id,{...guest,version:1}))).status,409);
  assert.deepEqual(records(app).map(rows=>rows.length),[1,2,1,1,0,0]);
  assert.deepEqual(app.store.all('PRAGMA foreign_key_check'),[]);
});
