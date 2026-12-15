// Exercise the public Worker, its signed forms and the real staff endpoints.
// Each scenario starts with a fresh isolated SQLite database. No network or mail.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {provision, api, ok, brand} = require('./starter-fixture.cjs');

const family = {guardian:'Casey Vale', email:'casey@vale.test', player:'Robin Vale', birthDate:'2021-07-09', consent:'yes'};
const sibling = {...family, player:'Taylor Vale', birthDate:'2022-07-09'};
const other = {...family,guardian:'Riley Lake', email:'riley@family.test', player:'Blair Lake'};
const fixture = {
  title:'Meadow skills', description:'Two days of practice', venue:'North Field',
  dates:['2030-07-09','2030-07-11'],startTime:'09:30',endTime:'11:00',
  minAge:8,maxAge:11,priceCents:9050,capacity:4
};
const owner = (app,route,input) => api(app,app.owner,'programmes/'+route,input);
const change = p=>({requestId:randomUUID(),id:p.id,expectedVersion:p.version});
const list = (app,p)=>ok(owner(app,'registrations',{id:p.id}));
const roster = (app,p,actor=app.owner)=>ok(api(app,actor,'desk')).then(d=>d.sessions.filter(s=>s.programId===p.id));
async function publish(app,options={},prior) {
  const command = prior ? change(prior) : {requestId:randomUUID(),expectedVersion:0};
  const {programme} = await ok(owner(app,'save',{...command,terms:{
    ...fixture,timeZone:brand(new URL(app.origin).hostname.split('.')[1]).timeZone,...prior?.terms,...options
  }}));
  return (await ok(owner(app,'publish',change(programme)))).programme;
}
async function ticket(app,p) {
  const response = await app.fetch(new Request(p.url));
  assert.equal(response.status,200);
  const html = await response.text();
  const value = /<input type="hidden" name="ticket" value="([^"]+)">/.exec(html)?.[1];
  assert(value,'open camp should supply a form ticket');
  return value;
}
const post = (app,p,fields,headers={})=>app.fetch(new Request(p.url,{
  method:'POST',headers:{origin:app.origin,'Content-Type':'application/x-www-form-urlencoded',...headers},
  body:new URLSearchParams(fields)
}));
function assertPrivate(html) {
  for (const record of [family,sibling,other]) {
    for (const key of ['guardian','email','player','birthDate']) {
      assert(!html.includes(record[key]),'private '+key+' leaked');
    }
  }
  assert.doesNotMatch(html,/__Host-ss_staff|\/workspace\/api\/|<script\b|\brec[a-z0-9]{14}\b/i);
}
async function outcome(response,expected) {
  const r = await response;
  const html = await r.text();
  assert.match(r.headers.get('content-type'),/^text\/html\b/i);
  assert.match(r.headers.get('cache-control'),/no-store/);
  assert.match(r.headers.get('content-security-policy'),/default-src 'none'/);
  assert.equal(r.headers.get('set-cookie'),null);
  assert.equal(r.headers.get('location'),null);
  assertPrivate(html);
  const status = {confirmed:200,received:200,review:200,invalid:400,ineligible:400,changed:409,conflict:409,full:409,retry:503};
  assert.equal(r.status,status[expected],expected);
  assert(html.includes('data-outcome="'+expected+'"'),'expected '+expected+' outcome');
  if (expected!=='confirmed') assert.doesNotMatch(html,/data-outcome="confirmed"|C\$\d/);
  return html;
}
async function checkCounts(app,p,confirmed,review=0) {
  const result = await list(app,p);
  assert.doesNotMatch(JSON.stringify(result),/birthDate|202[12]-07-09|identity_key/);
  assert.equal(result.confirmed,confirmed);
  assert.equal(result.review,review);
  assert.equal(result.capacity,p.terms.capacity);
  const camps = await ok(api(app,app.owner,'programmes'));
  assert.deepEqual(camps.registrationCounts[p.id],{confirmed,review});
  assert(!JSON.stringify(camps).includes(family.email),'programme counts should not include family contacts');
  return result.registrations;
}

test('one public booking covers every selected day once, even after lost responses, sibling and returning visits',async t=>{
  const app = await provision(t,'pine'), p = await publish(app);
  const original = {...family,ticket:await ticket(app,p)};
  const duplicate = {...family,ticket:await ticket(app,p)};
  assert.notEqual(original.ticket,duplicate.ticket);
  const receipt = await outcome(post(app,p,original),'confirmed');
  assert(receipt.includes('C$90.50'));
  app.restart();
  const committed = app.storage.changes();
  assert.equal(await outcome(post(app,p,original),'confirmed'),receipt);
  await outcome(post(app,p,{...original,player:other.player}),'conflict');
  assert.equal(app.storage.changes(),committed);
  await outcome(post(app,p,{...duplicate,email:family.email.toUpperCase(),player:' Robin  Vale '}),'received');
  const rows = await checkCounts(app,p,1);
  assert.equal(rows.length,1);
  const [r] = rows;
  assert.equal(r.status,'confirmed');
  assert.equal(r.priceCents,9050);
  assert.deepEqual(r.dates,p.terms.dates);
  assert.equal(r.age,9);
  for (const field of ['guardian','player','email']) assert.equal(r[field],family[field]);

  await outcome(post(app,p,{...sibling,ticket:await ticket(app,p)}),'confirmed');
  const days = await roster(app,p);
  assert.deepEqual(days.map(s=>s.date),p.terms.dates);
  for (const day of days) {
    assert.equal(day.capacityUsed,2);
    assert.deepEqual(day.players.map(v=>v.name).sort(),[family.player,sibling.player]);
  }
  const appearances = days.flatMap(s=>s.players);
  assert.equal(new Set(appearances.map(v=>v.attendanceId)).size,4);
  assert.equal(new Set(appearances.map(v=>v.playerId)).size,2);
  assert.equal((await checkCounts(app,p,2)).length,2);
  const next = await publish(app,{title:'Later camp',dates:['2030-08-02']});
  await outcome(post(app,next,{...family,ticket:await ticket(app,next)}),'confirmed');
  const [later] = await roster(app,next);
  assert.equal(later.players.length,1);
  assert.equal(later.players[0].playerId,days[0].players.find(v=>v.name===family.player).playerId);
  assert.equal((await checkCounts(app,next,1)).length,1);
});

test('signed tickets cannot change camp or club, and only the correct owner can view guardian details', async t=>{
  const pine = await provision(t,'pine'), lake = await provision(t,'lake');
  const a = await publish(pine), b = await publish(lake);
  const another = await publish(pine,{title:'Second camp',dates:['2030-08-10']});
  const saved = await ticket(pine,a);
  for (const [app,camp] of [[pine,another],[lake,b]]) {
    assert.equal((await post(app,camp,{...family,ticket:saved})).status,403);
  }
  const wrong = {...a,url:lake.origin+new URL(a.url).pathname};
  assert([403,404].includes((await post(lake,wrong,{...family,ticket:saved})).status));
  assert.equal((await api(pine,lake.owner,'programmes/registrations',{id:a.id})).status,403);
  assert.equal((await owner(lake,'registrations',{id:a.id})).status,404);
  assert.equal((await owner(pine,'registrations',{id:b.id})).status,404);
  await outcome(post(pine,a,{...family,ticket:saved}),'confirmed');
  assertPrivate(await (await pine.fetch(new Request(a.url))).text());
  assertPrivate(await (await lake.fetch(new Request(b.url))).text());
  assert.deepEqual((await list(lake,b)).registrations,[]);
  assert.deepEqual((await list(pine,another)).registrations,[]);
  assert((await roster(lake,b)).every(s=>s.players.length===0));
  await outcome(post(lake,b,{...family,ticket:await ticket(lake,b)}),'confirmed');
  assert.notEqual((await roster(pine,a))[0].players[0].playerId,(await roster(lake,b))[0].players[0].playerId);

  const email='coach@pine.test';
  await ok(api(pine,pine.owner,'users/save',{email,name:'Pitch coach',role:'coach'}));
  const coach = pine.auth.createVerifiedSession(email);
  assert.deepEqual(await roster(pine,a,coach),[]);
  const [assigned] = await roster(pine,a);
  await ok(api(pine,pine.owner,'assign',{email,sessionId:assigned.id,assigned:true}));
  const desk = await ok(api(pine,coach,'desk'));
  assert.deepEqual(desk.sessions.map(s=>s.id),[assigned.id]);
  assert.equal(desk.sessions[0].players[0].name,family.player);
  for (const value of [family.guardian,family.email,family.birthDate,'priceCents','familyId','bookingId']) {
    assert(!JSON.stringify(desk).includes(value),'coach received private data');
  }
  assert.equal((await api(pine,coach,'programmes/registrations',{id:a.id})).status,403);
  assert.equal((await api(pine,pine.owner,'programmes/registrations',{id:a.id},{'X-CSRF-Token':'bad'})).status,403);
  assert.equal((await pine.request('desk')).status,401);
});

test('request shape, origin, consent, age and overposting checks run before enrolment',async t=>{
  const app = await provision(t,'pine'), p = await publish(app);
  const valid = {...family,ticket:await ticket(app,p)};
  const before = app.storage.changes();
  for (const origin of ['null','https://elsewhere.test','']) {
    assert.equal((await post(app,p,valid,{origin})).status,403);
  }
  assert.equal((await post(app,p,valid,{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await post(app,p,valid,{'Content-Type':'application/json'})).status,415);
  assert.equal((await post(app,p,{...valid,guardian:'g'.repeat(9000)})).status,413);
  assert.equal((await post(app,p,family)).status,403);
  const forged = valid.ticket.slice(0,-1)+(valid.ticket.endsWith('a')?'b':'a');
  assert.equal((await post(app,p,{...valid,ticket:forged})).status,403);
  for (const key of Object.keys(family)) {
    const fields = new URLSearchParams(valid);
    fields.delete(key);
    assert.equal((await post(app,p,fields)).status,400,'missing '+key);
  }
  const duplicateKey = new URLSearchParams(valid);
  duplicateKey.append('player',sibling.player);
  assert.equal((await post(app,p,duplicateKey)).status,400);
  for (const patch of [
    {consent:''},{consent:'no'},{guardian:''},{player:' '},{email:'not-a-mailbox'},{birthDate:'2020-02-31'},
    {guardian:'<script>unsafe</script>'},{priceCents:'1'},{capacity:'300'},{dates:'2031-08-02'},
    {playerId:'recabcdefghijklmn'},{programmeId:p.id},{confirmed:'true'},{version:'999'}
  ]) {
    const response = await post(app,p,{...valid,...patch});
    assert.equal(response.status,400,Object.keys(patch)[0]);
    assertPrivate(await response.text());
  }
  await outcome(post(app,p,{...valid,birthDate:'2022-07-10'}),'ineligible');
  await outcome(post(app,p,{...valid,birthDate:'2018-07-09'}),'ineligible');
  assert.equal(app.storage.changes(),before);
  assert.deepEqual((await list(app,p)).registrations,[]);
  assert((await roster(app,p)).every(s=>s.players.length===0));
});

test('intake is opt-in, switching it off invalidates open forms and expired tickets cannot book',async t=>{
  const app = await provision(t,'pine'), p = await publish(app);
  const form = {...family,ticket:await ticket(app,p)};
  const before = app.storage.changes();
  const later = Date.now() + 3*60*60*1000;
  const clock = t.mock.method(Date,'now',()=>later);
  try {
    const stale = await post(app,p,form);
    assert.equal(stale.status,403);
    const html = await stale.text();
    assertPrivate(html);
    assert(html.includes('data-outcome="expired"'));
  } finally { clock.mock.restore(); }
  for (const enabled of [undefined, 'false']) {
    app.env.PARENT_REGISTRATION_ENABLED=enabled;
    app.restart();
    const closed = await app.fetch(new Request(p.url));
    assert.equal(closed.status,200);
    assert.doesNotMatch(await closed.text(),/<form\b|name="ticket"/);
    assert.equal((await post(app,p,form)).status,404);
  }
  assert.equal(app.storage.changes(),before);
  assert.equal((await list(app,p)).confirmed,0);
});

test('an interrupted save leaves no partial roster and the original form can be retried', async t=>{
  const app = await provision(t,'lake'), p = await publish(app,{capacity:1});
  const claim = {...family,ticket:await ticket(app,p)};
  app.storage.failOnce(/INSERT INTO camp_roster/i);
  await outcome(post(app,p,claim),'retry');
  app.restart();
  assert.deepEqual((await list(app,p)).registrations,[]);
  assert((await roster(app,p)).every(s=>s.players.length===0));
  await outcome(post(app,p,claim),'confirmed');
  assert.equal((await checkCounts(app,p,1)).length,1);
  assert.deepEqual((await roster(app,p)).map(s=>s.players.map(v=>v.name)),p.terms.dates.map(()=>[family.player]));
});

test('concurrent requests for the last package seat cannot split the schedule or overbook it', async t=>{
  const app = await provision(t,'lake'), p = await publish(app,{capacity:1});
  const claims = [{...family,ticket:await ticket(app,p)},{...other,ticket:await ticket(app,p)}];
  const results = await Promise.all(claims.map(fields=>post(app,p,fields)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const who = results.findIndex(r=>r.status===200);
  await outcome(results[who],'confirmed');
  await outcome(results[1-who],'full');
  app.restart();
  await outcome(post(app,p,claims[who]),'confirmed');
  await outcome(post(app,p,claims[1-who]),'full');
  const full = await app.fetch(new Request(p.url));
  assert.doesNotMatch(await full.text(),/<form\b/i);
  const rows = await checkCounts(app,p,1);
  assert.deepEqual(rows.map(r=>r.player),[claims[who].player]);
  const days = await roster(app,p);
  assert.deepEqual(days.map(s=>s.players.map(v=>v.name)),p.terms.dates.map(()=>[claims[who].player]));
});

test('stale forms do not apply new terms silently and earlier bookings retain the approved offer', async t=>{
  const app = await provision(t,'pine'), p = await publish(app);
  const original = {...family,ticket:await ticket(app,p)};
  const stale = {...sibling,ticket:await ticket(app,p)};
  await outcome(post(app,p,original),'confirmed');
  const revised = await publish(app,{priceCents:12345},p);
  assert.equal(revised.url,p.url);
  await outcome(post(app,p,stale),'changed');
  const receipt = await outcome(post(app,revised,{...sibling,ticket:await ticket(app,revised)}),'confirmed');
  assert(receipt.includes('C$123.45'));
  const earlier = await outcome(post(app,revised,original),'confirmed');
  assert(earlier.includes('C$90.50') && !earlier.includes('C$123.45'));
  const rows = await checkCounts(app,revised,2);
  assert.equal(rows.find(r=>r.player===family.player).priceCents,p.terms.priceCents);
  assert.equal(rows.find(r=>r.player===sibling.player).priceCents,revised.terms.priceCents);
  const withdrawn = {...other,ticket:await ticket(app,revised)};
  await ok(owner(app,'withdraw',change(revised)));
  assert.equal((await post(app,revised,withdrawn)).status,404);
  assert.equal((await list(app,revised)).confirmed,2);
  assert((await roster(app,p)).every(s=>s.players.length===2));
});

test('each academy fills exactly 24 places across five dates when 36 families use open forms',async t=>{
  for (const slug of ['pine','lake']) {
    const app=await provision(t,slug);
    const dates=['2030-07-08','2030-07-09','2030-07-10','2030-07-11','2030-07-12'];
    const camp=await publish(app,{capacity:24,dates});
    const entries=await Promise.all(Array.from({length:36},async (_,i)=>({
      ...family,guardian:'Family '+i,email:'family'+i+'@'+slug+'.test',player:'Player '+i,ticket:await ticket(app,camp)
    })));
    const replies=await Promise.all(entries.map(fields=>post(app,camp,fields)));
    assert.equal(replies.filter(r=>r.status===200).length,24);
    assert.equal(replies.filter(r=>r.status===409).length,12);
    for (const r of replies) await outcome(r,r.status===200?'confirmed':'full');
    app.restart();
    const confirmed=await checkCounts(app,camp,24);
    assert.equal(new Set(confirmed.map(r=>r.bookingId)).size,24);
    assert(confirmed.every(r=>r.confirmation==='draft'));
    const drafts=app.store.all('SELECT booking,recipient FROM camp_confirmation_drafts');
    assert.equal(drafts.length,24);
    assert.deepEqual(new Map(drafts.map(r=>[r.booking,r.recipient])),new Map(confirmed.map(r=>[r.bookingId,r.email])));
    const expected=entries.filter((_,i)=>replies[i].ok).map(row=>row.player).sort();
    const days=await roster(app,camp);
    assert.deepEqual(days.map(s=>s.date),dates);
    for (const day of days) {
      assert.equal(day.capacityUsed,24);
      assert.deepEqual(day.players.map(p=>p.name).sort(),expected);
    }
    assert.equal(new Set(days.flatMap(s=>s.players.map(p=>p.attendanceId))).size,120);
    assert.deepEqual(app.store.all('PRAGMA foreign_key_check'),[]);
  }
});

test('a burst of invalid submissions is limited without blocking a different family or consuming a seat',async t=>{
  const app=await provision(t,'lake'), p=await publish(app,{capacity:1});
  const fields={...family,ticket:await ticket(app,p)};
  const source={'cf-connecting-ip':'192.0.2.1'};
  const before=app.storage.changes();
  for (let i=0;i<40;i++) assert.equal((await post(app,p,family,source)).status,403);
  const blocked=await post(app,p,fields,source);
  assert.equal(blocked.status,429);
  assertPrivate(await blocked.text());
  assert.equal(app.storage.changes(),before);
  await outcome(post(app,p,fields,{'cf-connecting-ip':'192.0.2.2'}),'confirmed');
  await checkCounts(app,p,1);
});

test('ambiguous names require the correct owner and explicit review, with no automatic extra booking', async t=>{
  const app = await provision(t,'pine'), otherClub = await provision(t,'lake');
  const p = await publish(app), foreign = await publish(otherClub);
  const otherCamp = await publish(app,{title:'Another camp',dates:['2030-09-10']});
  const submit = async fields=>post(app,p,{...fields,ticket:await ticket(app,p)});
  await outcome(submit(family),'confirmed');
  const secondContact = {...family,guardian:other.guardian,email:other.email};
  await outcome(submit(secondContact),'review');
  await outcome(submit(secondContact),'review');
  const rows = await checkCounts(app,p,1,1);
  const pending = rows.find(r=>r.status==='review');
  assert(pending?.id);
  assert((await roster(app,p)).every(s=>s.players.length===1));
  const resolve = {programmeId:p.id,id:pending.id,decision:'accept'};
  const email = 'coach@pine.test';
  await ok(api(app,app.owner,'users/save',{email,name:'Field Coach',role:'coach'}));
  const coach = app.auth.createVerifiedSession(email);
  assert.equal((await api(app,coach,'programmes/resolve',resolve)).status,403);
  assert.equal((await api(app,app.owner,'programmes/resolve',resolve,{'X-CSRF-Token':'bad'})).status,403);
  assert.equal((await owner(otherClub,'resolve',{...resolve,programmeId:foreign.id})).status,404);
  assert.equal((await owner(app,'resolve',{...resolve,programmeId:otherCamp.id})).status,404);
  assert.equal((await owner(app,'resolve',resolve)).status,409,'the enrolled player must not be added twice');
  const declined = await ok(owner(app,'resolve',{...resolve,decision:'decline'}));
  assert.equal(declined.review,0);
  await outcome(submit(secondContact),'received');
  await checkCounts(app,p,1);
  await outcome(submit({...family,birthDate:sibling.birthDate}),'review');
  const namesake = (await checkCounts(app,p,1,1)).find(r=>r.status==='review');
  const approved = {...resolve,id:namesake.id};
  app.env.PARENT_REGISTRATION_ENABLED='false';
  app.restart();
  assert.equal((await owner(app,'resolve',approved)).status,409);
  await checkCounts(app,p,1,1);
  app.env.PARENT_REGISTRATION_ENABLED='true';
  app.restart();
  const accepted = await ok(owner(app,'resolve',approved));
  assert.equal(accepted.confirmed,2);
  assert.equal(accepted.review,0);
  app.restart();
  assert.deepEqual(await ok(owner(app,'resolve',approved)),accepted);
  assert.equal((await owner(app,'resolve',{...approved,decision:'decline'})).status,409);
  await checkCounts(app,p,2);
  for (const day of await roster(app,p)) {
    assert.equal(day.players.length,2);
    assert.equal(new Set(day.players.map(player=>player.playerId)).size,2);
  }
});
