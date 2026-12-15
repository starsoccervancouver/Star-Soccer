const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {brand, localStorage, settings, sessionInput} = require('./starter-fixture.cjs');

const terms = {
  title: 'Summer skills', venue: 'Lake Field', description: 'Small groups and games.',
  timeZone: 'Europe/London', dates: ['2030-07-09', '2030-07-10'], startTime: '09:30', endTime: '11:00',
  minAge: 7, maxAge: 12, capacity: 4, priceCents: 12550
};
const command = p => ({requestId: randomUUID(), ...(p && {id: p.id}), expectedVersion: p?.version ?? 0});
const signUp = (p, fields = {}) => ({
  requestId: randomUUID(), version: p.version, guardian: 'Casey Lake', email: 'casey@lake.test',
  player: 'Robin Lake', birthDate: '2023-07-09', consent: 'yes', ...fields
});
const tables = ['camp_roster','camp_bookings','camp_registration_requests','camp_players','camp_families','camp_registration_key'];
const counts = store => tables.map(table=>store.get('SELECT COUNT(*) AS n FROM '+table).n);

async function fixture(t, slug = 'pine') {
  const {initializeNativeStarter} = await import('../private-attendance/native-starter.mjs');
  const {durableSqliteStore} = await import('../private-attendance/cloudflare/storage.mjs');
  const storage = localStorage(), store = durableSqliteStore(storage);
  t.after(storage.close);
  const env = settings(slug), club = brand(slug);
  let now = new Date('2029-02-28T12:00:00Z');
  const start = () => initializeNativeStarter({
    store, clock: () => now, clubId: env.CLUB_ID, clubSite: club.siteUrl, origin: env.COACH_ORIGIN,
    ownerEmail: env.COACH_OWNER_EMAIL, ownerName: env.COACH_OWNER_NAME, timeZone: club.timeZone
  });
  const desk = start(), owner = desk.coaches.actor(env.COACH_OWNER_EMAIL);
  const save = (changes, p) => desk.programmes.save(owner, {
    ...command(p), terms: {...(p?.terms ?? terms), ...changes}
  }).programme;
  const publish = (changes, p) => desk.programmes.publish(owner,command(save(changes,p))).programme;
  const submit = (p, fields) => desk.registrations.submit(p.token,signUp(p,fields));
  const list = p => desk.registrations.list(owner,p.id);
  return {storage, store, start, ...desk, owner, save, publish, submit, list, setTime: date => {now = new Date(date);}};
}

test('the programme upgrade is additive, fails atomically and never reconstructs partial registration tables', async t => {
  const {storage, store, start, owner, publish, roster} = await fixture(t);
  const p = publish(), prior = roster(owner), metadata = store.get('SELECT * FROM ol_import');
  for (const table of tables) store.run('DROP TABLE '+table);
  const before = storage.changes();
  storage.failOnce(/CREATE TABLE camp_bookings/);
  assert.throws(start, /Simulated interruption/);
  assert.equal(store.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'camp_%'").n, 0);
  const upgraded = start();
  assert.deepEqual(upgraded.roster(owner),prior);
  assert.deepEqual(upgraded.programmes.get(owner,p.id),p);
  assert.deepEqual(store.get('SELECT * FROM ol_import'),metadata);
  assert.deepEqual(counts(store),[0,0,0,0,0,0]);
  assert.equal(storage.changes(),before);
  store.run('DROP TABLE camp_roster');
  assert.throws(start,/CLUB_STORE_MISMATCH/);
});

test('one package, scoped dated rosters and reusable family and player identities survive restart in each academy', async t => {
  const a = await fixture(t), b = await fixture(t,'lake');
  for (const [desk,other] of [[a,b],[b,a]]) {
    const {owner, coaches, store, publish, submit, registrations, start, list} = desk;
    const p = publish(), q = publish({title:'Another camp',dates:['2030-07-23']});
    const {session} = desk.createSession(owner,sessionInput());
    assert.equal(other.registrations.offer(p.token),null);
    assert.deepEqual(other.registrations.submit(p.token,signUp(p)),{status:'unavailable'});
    assert.throws(()=>other.registrations.list(other.owner,p.id),{code:'PROGRAMME_NOT_FOUND'});
    assert.deepEqual(registrations.offer(p.token),{version:p.version,terms,full:false,closed:false});
    const {title,venue,startTime,endTime,timeZone,priceCents,dates} = terms;
    assert.deepEqual(submit(p),{status:'confirmed',replay:false,title,venue,startTime,endTime,timeZone,priceCents,dates});
    assert.equal(submit(p,{player:'Kai Lake',birthDate:'2017-07-10'}).status,'confirmed');
    assert.equal(submit(q,{guardian:'CASEY LAKE',email:'CASEY@lake.test',player:'Robin    Lake'}).status,'confirmed');
    assert.deepEqual(counts(store),[5,3,3,2,1,1]);
    const restarted = start(), rows = restarted.roster(owner).sessions;
    const camp = rows.filter(row=>row.programId===p.id);
    assert.deepEqual(camp.map(s=>s.date),terms.dates);
    assert.deepEqual(camp.map(s=>s.players.map(player=>player.age)),[[12,7],[12,7]]);
    assert.equal(camp.every(s=>s.registered===2&&s.expected===2&&s.capacityUsed===2&&s.counts.confirmed===2),true);
    assert.equal(new Set(camp.flatMap(s=>s.players.map(player=>player.attendanceId))).size,4);
    const returning = rows.find(s=>s.programId===q.id).players[0];
    assert.equal(returning.playerId,camp[0].players.find(player=>player.name===returning.name).playerId);
    assert.deepEqual(rows.find(s=>s.id===session.id).players,[]);
    const user = {email:'staff@'+owner.email.split('@')[1],name:'Game Coach',role:'coach'};
    coaches.saveUser(owner,user);
    const coach = coaches.actor(user.email);
    desk.storage.failOnce(/FROM camp_roster/);
    assert.deepEqual(restarted.roster(coach).sessions,[]);
    // Clear the injected check without leaving it in the adapter for the next read.
    desk.storage.failOnce(null);
    coaches.assign(owner,{email:user.email,sessionId:camp[1].id,assigned:true});
    assert.deepEqual(restarted.overview(coach).sessions,[camp[1]]);
    for (const actor of [owner,coach]) {
      assert.doesNotMatch(JSON.stringify(restarted.roster(actor).sessions),/Casey|@|birth|2023-07|price|12550|familyId|bookingId/i);
    }
    assert.throws(()=>registrations.list({...coach,role:'owner'},p.id),{code:'OWNER_ONLY'});
    assert.throws(()=>registrations.counts(coach),{code:'OWNER_ONLY'});
    assert.deepEqual(registrations.counts(owner).get(p.id),{confirmed:2,review:0});
    assert.equal(list(p).registrations.every(r=>r.email==='casey@lake.test'&&r.priceCents===terms.priceCents),true);
    assert.doesNotMatch(JSON.stringify(store.all('SELECT * FROM ol_event')),/Casey|Robin|2023-07|2017-07/i);
    for (const table of tables) assert.doesNotMatch(JSON.stringify(store.all('SELECT * FROM '+table)),/2023-07-09|2017-07-10/);
    assert.deepEqual(store.all('PRAGMA foreign_key_check'),[]);
  }
  assert.notEqual(a.store.get('SELECT identity_key FROM camp_players LIMIT 1').identity_key,
    b.store.get('SELECT identity_key FROM camp_players LIMIT 1').identity_key);
});

test('interrupted saves roll back bookings and all dates, and retries cannot consume a second seat', async t => {
  const {storage,store,start,publish,registrations} = await fixture(t);
  const p = publish({capacity:1}), input = signUp(p);
  for (const pattern of [/INSERT INTO camp_players/,/INSERT INTO camp_roster/,/INSERT INTO ol_event/]) {
    storage.failOnce(pattern);
    assert.throws(()=>registrations.submit(p.token,input),/Simulated interruption/);
    assert.deepEqual(counts(store),[0,0,0,0,0,0]);
  }
  const result = registrations.submit(p.token,input);
  assert.equal(result.status,'confirmed');
  const before = storage.changes(), after = start().registrations;
  assert.deepEqual(after.submit(p.token,input),{...result,replay:true});
  assert.equal(after.submit(p.token,{...input,player:'Changed'}).status,'conflict');
  assert.equal(after.submit(p.token,signUp(p,{guardian:' CASEY   LAKE ',player:'robin Lake',email:'CASEY@LAKE.TEST'})).status,'received');
  assert.equal(after.submit(p.token,signUp(p,{player:'Other Lake'})).status,'full');
  assert.equal(after.offer(p.token).full,true);
  assert.equal(storage.changes(),before);
  assert.deepEqual(counts(store),[2,1,1,1,1,1]);
});

test('eligibility and closing time use the first camp day, with no writes for invalid fields or missing dates', async t => {
  const {storage,store,setTime,publish,submit,registrations,programmes} = await fixture(t);
  const p = publish({dates:[...terms.dates].reverse()});
  const before = storage.changes();
  for (const fields of [{consent:'no'},{guardian:''},{birthDate:'2021-02-29'},{birthDate:'2029-05-01'},
    {priceCents:1},{email:'a..b@lake.test'},{email:'a@camp.-school.test'},{email:'.a@school.test'},
    {version:'2'},{requestId:'123'},{player:'<em>Player</em>'}]) {
    assert.equal(submit(p,fields).status,'invalid');
  }
  for (const birthDate of ['2023-07-10','2017-07-09']) assert.equal(submit(p,{birthDate}).status,'ineligible');
  setTime('2030-07-09T08:29:59.999Z');
  assert.equal(programmes.closed(p.terms),false);
  assert.equal(registrations.offer(p.token).closed,false);
  setTime('2030-07-09T08:30:00Z');
  assert.equal(programmes.closed(p.terms),true);
  assert.equal(registrations.offer(p.token).closed,true);
  assert.equal(submit(p).status,'unavailable');
  assert.equal(storage.changes(),before);
  setTime('2030-07-08T08:30:00Z');
  store.run('UPDATE academy_programme_sessions SET slot=NULL WHERE programme=? AND day=?',p.id,terms.dates[1]);
  assert.equal(registrations.offer(p.token),null);
  assert.equal(submit(p).status,'unavailable');
  assert.deepEqual(counts(store),[0,0,0,0,0,0]);
});

test('published terms drive seats and price while drafts, withdrawals and retries preserve approved offers', async t => {
  const {owner,programmes,publish,save,submit,registrations,list,roster} = await fixture(t);
  const p = publish(), initial = signUp(p);
  const receipt = registrations.submit(p.token,initial);
  const draft = save({priceCents:0,capacity:2,title:'New title'},p);
  assert.equal(list(p).capacity,terms.capacity);
  assert.equal(registrations.offer(p.token).version,p.version);
  const revised = programmes.publish(owner,command(draft)).programme;
  assert.equal(submit(p,{player:'Second'}).status,'changed');
  assert.equal(submit(revised,{player:'Second'}).priceCents,0);
  assert.equal(list(revised).capacity,2);
  assert.deepEqual(list(p).registrations.map(r=>r.priceCents).sort((a,b)=>a-b),[0,terms.priceCents]);
  const prior = roster(owner);
  let current = revised;
  for (const delta of [{capacity:1},{startTime:'10:00'},{dates:['2030-07-09']},{venue:'West Field'},{minAge:8}]) {
    current = save({...revised.terms,...delta},current);
    assert.throws(()=>programmes.publish(owner,command(current)),{code:'PROGRAMME_BOOKED'});
    assert.equal(registrations.offer(p.token).version,revised.version);
    assert.deepEqual(roster(owner),prior);
  }
  programmes.withdraw(owner,command(current));
  assert.equal(registrations.offer(p.token),null);
  assert.equal(submit(p).status,'unavailable');
  assert.deepEqual(registrations.submit(p.token,initial),{...receipt,replay:true});
  assert.deepEqual(roster(owner),prior);
});

test('owner review rechecks contact conflicts and seats, and keeps the original price across a new offer', async t => {
  const {store,storage,owner,publish,submit,list,registrations} = await fixture(t);
  const p = publish({capacity:2});
  assert.equal(submit(p).status,'confirmed');
  for (const changed of [{guardian:'Another guardian'},{email:'other@lake.test'}]) {
    assert.equal(submit(p,changed).status,'review');
    const item = list(p).registrations.find(row=>row.status==='review');
    assert.equal(item.blocked,true);
    const decision = {programmeId:p.id,id:item.id,decision:'accept'};
    assert.throws(()=>registrations.resolve(owner,decision),{code:'REGISTRATION_CONFLICT'});
    assert.equal(registrations.resolve(owner,{...decision,decision:'decline'}).review,0);
    assert.equal(submit(p,changed).status,'received');
  }
  const pending = signUp(p,{birthDate:'2021-07-09'});
  assert.equal(registrations.submit(p.token,pending).status,'review');
  const candidate = list(p).registrations.find(row=>row.status==='review');
  assert.equal(candidate.blocked,false);
  const decision = {programmeId:p.id,id:candidate.id,decision:'accept'};
  assert.equal(submit(p,{player:'Sibling'}).status,'confirmed');
  assert.equal(list(p).registrations.find(row=>row.id===candidate.id).blocked,true);
  assert.throws(()=>registrations.resolve(owner,decision),{code:'REGISTRATION_UNAVAILABLE'});
  const revised = publish({priceCents:39000,capacity:3},p);
  storage.failOnce(/INSERT INTO ol_event/);
  assert.throws(()=>registrations.resolve(owner,decision),/Simulated interruption/);
  assert.equal(list(p).review,1);
  assert.deepEqual(counts(store),[4,2,5,2,1,1]);
  const accepted = registrations.resolve(owner,decision);
  assert.equal(accepted.confirmed,3);
  assert.equal(accepted.registrations.find(row=>row.id===candidate.id).priceCents,terms.priceCents);
  assert.deepEqual(registrations.resolve(owner,decision),accepted);
  assert.equal(registrations.submit(p.token,pending).priceCents,terms.priceCents);
  assert.equal(registrations.offer(revised.token).full,true);
  assert.deepEqual(counts(store),[6,3,5,3,1,1]);
});

test('a rescheduled camp with only pending requests must receive a new form before accepting the new dates', async t => {
  const {owner,publish,submit,list,registrations,roster} = await fixture(t);
  assert.equal(submit(publish()).status,'confirmed');
  const p = publish({title:'Later camp',dates:['2030-08-07']});
  const child = {birthDate:'2020-07-09'};
  assert.equal(submit(p,child).status,'review');
  const [pending] = list(p).registrations;
  const updated = publish({dates:['2030-08-15','2030-08-16'],priceCents:5000},p);
  const decision = {programmeId:p.id,id:pending.id,decision:'accept'};
  assert.equal(list(updated).registrations[0].blocked,true);
  assert.throws(()=>registrations.resolve(owner,decision),{code:'REGISTRATION_UNAVAILABLE'});
  assert.equal(submit(p,child).status,'changed');
  assert.equal(submit(updated,child).status,'review');
  const fresh = list(updated).registrations.find(row=>!row.blocked);
  assert.deepEqual(fresh.dates,updated.terms.dates);
  registrations.resolve(owner,{...decision,decision:'decline'});
  const approved = registrations.resolve(owner,{...decision,id:fresh.id});
  assert.equal(approved.confirmed,1);
  assert.equal(approved.registrations[0].priceCents,5000);
  const days = roster(owner).sessions.filter(row=>row.programId===p.id);
  assert.deepEqual(days.filter(row=>row.registered).map(row=>row.date),updated.terms.dates);
  assert.equal(days.find(row=>row.date===p.terms.dates[0]).status,'Cancelled');
});
