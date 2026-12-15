// Actual Worker requests against isolated fictional SQLite stores. The only
// available mailbox is the local table of unsent confirmation drafts.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {api,brand,ok,provision,sessionInput,settings}=require('./starter-fixture.cjs');
const family={guardian:'Drew Reed',email:'drew@family.test',player:'Avery Reed',birthDate:'2020-07-07',consent:'yes'};
const ref=p=>({requestId:randomUUID(),expectedVersion:p?.version||0,...(p?{id:p.id}:{})});
const owner=(app,cmd,body)=>api(app,app.owner,'programmes/'+cmd,body);
const list=(app,p)=>ok(owner(app,'registrations',{id:p.id})).then(v=>v.registrations);
const selection=(p,r)=>({programmeId:p.id,bookingId:r.bookingId});
const preview=(app,p,r)=>ok(owner(app,'draft',selection(p,r))).then(v=>v.draft);
const retry=(app,p,r)=>ok(owner(app,'retry-draft',selection(p,r)));
const totals=app=>['camp_bookings','camp_confirmation_jobs','camp_confirmation_drafts','camp_roster']
  .map(table=>app.store.get('SELECT count(*) AS n FROM '+table).n);
async function publish(app,edits={},prior) {
  const terms={title:'Field skills',venue:'North Field',description:'Small groups',
    dates:['2030-07-09','2030-07-11'],startTime:'09:30',endTime:'11:00',
    timeZone:brand(new URL(app.origin).hostname.split('.')[1]).timeZone,
    minAge:7,maxAge:12,priceCents:9050,capacity:8,...prior?.terms,...edits};
  const {programme}=await ok(owner(app,'save',{...ref(prior),terms}));
  return (await ok(owner(app,'publish',ref(programme)))).programme;
}
async function form(app,p,changes={}) {
  const html=await (await app.fetch(new Request(p.url))).text();
  const ticket=/name="ticket" value="([^"]+)"/.exec(html)?.[1];
  assert(ticket);
  return {...family,...changes,ticket};
}
async function submit(app,p,fields,state='confirmed') {
  const response=await app.fetch(new Request(p.url,{method:'POST',
    headers:{origin:app.origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)}));
  const html=await response.text();
  assert(html.includes('data-outcome="'+state+'"'),state+' expected, got '+response.status);
  for (const privateData of [fields.player,fields.email,fields.guardian,'bookingId','Confirmation draft','No payment recorded'])
    assert(!html.includes(privateData));
}

test('each academy keeps one private, branded draft per accepted booking through replays and restarts',async t=>{
  const pair=[];
  for (const slug of ['pine','lake']) {
    const club=brand(slug),app=await provision(t,slug),p=await publish(app);
    const entries=await Promise.all([form(app,p),form(app,p)]);
    await submit(app,p,entries[0]);
    const [r]=await list(app,p);
    assert.equal(r.confirmation,'draft');
    const draft=await preview(app,p,r);
    assert.equal(draft.to,family.email);
    assert.deepEqual(draft.club,{name:club.name,siteUrl:club.siteUrl,accent:club.accent});
    assert.equal(draft.paymentStatus,'No payment recorded');
    assert(draft.subject.includes(club.name) && draft.subject.includes(p.terms.title));
    for (const value of [club.name,club.siteUrl,family.guardian,family.player,club.timeZone,p.terms.venue,
      'July 9, 2030','July 11, 2030','9:30 am','11:00 am','C$90.50',draft.paymentStatus]) assert(draft.text.includes(value));
    for (const value of [family.birthDate,r.id,r.bookingId,p.id,p.token,'July 10',slug==='pine'?'Lake Academy':'Pine Academy'])
      assert(!JSON.stringify(draft).includes(value));
    assert.equal(draft.text.split('C$90.50').length,2);
    assert.deepEqual(totals(app),[1,1,1,2]);
    app.restart();
    const before=app.storage.changes();
    await Promise.all([submit(app,p,entries[0]),submit(app,p,entries[1],'received'),retry(app,p,r),retry(app,p,r)]);
    assert.deepEqual(await preview(app,p,r),draft);
    assert.equal(app.storage.changes(),before);
    assert.deepEqual((await ok(api(app,app.owner,'programmes'))).draftIssues,{});
    const desk=await ok(api(app,app.owner,'desk'));
    assert(!JSON.stringify(desk).includes(draft.subject));
    const coachEmail='pitch@'+slug+'.test';
    await ok(api(app,app.owner,'users/save',{email:coachEmail,name:'Pitch Coach',role:'coach'}));
    await ok(api(app,app.owner,'assign',{email:coachEmail,sessionId:desk.sessions[0].id,assigned:true}));
    const coach=app.auth.createVerifiedSession(coachEmail);
    for (const action of ['draft','retry-draft']) {
      const path='programmes/'+action,body=selection(p,r);
      assert.equal((await api(app,coach,path,body)).status,403);
      assert.equal((await api(app,app.owner,path,body,{'X-CSRF-Token':'bad'})).status,403);
      assert.equal((await owner(app,action,{...body,to:'elsewhere@sample.test'})).status,400);
      assert.equal((await owner(app,action,{...body,bookingId:r.id})).status,404);
    }
    assert.equal((await owner(app,'send',selection(p,r))).status,404);
    assert.equal((await owner(app,'draft',{...selection(p,r),send:true})).status,400);
    assert.deepEqual(totals(app),[1,1,1,2]);
    pair.push({app,p,r});
  }
  for (const [local,other] of [pair,pair.slice().reverse()]) {
    const {app,p,r}=local;
    for (const action of ['draft','retry-draft']) {
      for (const body of [selection(other.p,r),selection(p,other.r),selection(other.p,other.r)])
        assert.equal((await owner(app,action,body)).status,404);
      assert.equal((await api(app,other.app.owner,'programmes/'+action,selection(p,r))).status,403);
    }
    assert.deepEqual(totals(app),[1,1,1,2]);
  }
});

test('review approval uses parent terms, a returning player can have a new free booking, declines have no draft',async t=>{
  const app=await provision(t,'lake'),p=await publish(app);
  await submit(app,p,await form(app,p));
  const rejected=await form(app,p,{guardian:'Another Guardian'});
  await submit(app,p,rejected,'review');
  const pending=(await list(app,p)).find(r=>r.status==='review');
  assert.equal(pending.confirmation,undefined);
  await ok(owner(app,'resolve',{programmeId:p.id,id:pending.id,decision:'decline'}));
  await submit(app,p,rejected,'received');
  const candidate=await form(app,p,{birthDate:'2019-08-01'});
  await submit(app,p,candidate,'review');
  const waiting=(await list(app,p)).find(r=>r.status==='review');
  assert.deepEqual(totals(app),[1,1,1,2]);
  await publish(app,{title:'New title',priceCents:14000},p);
  const action={programmeId:p.id,id:waiting.id,decision:'accept'};
  const result=await ok(owner(app,'resolve',action));
  assert.equal(result.registrations.every(r=>r.confirmation==='draft'),true);
  const accepted=result.registrations.find(r=>r.id===waiting.id);
  const draft=await preview(app,p,accepted);
  assert(draft.text.includes('C$90.50') && draft.subject.includes('Field skills'));
  assert.doesNotMatch(draft.text,/New title|C\$140/);
  app.restart();
  await ok(owner(app,'resolve',action));
  await submit(app,p,candidate);
  assert.deepEqual(totals(app),[2,2,2,4]);
  const next=await publish(app,{title:'Free clinic',dates:['2030-08-10'],priceCents:0});
  await submit(app,next,await form(app,next));
  const [another]=await list(app,next);
  const free=await preview(app,next,another);
  assert.equal(free.paymentStatus,'No payment required');
  assert(free.text.includes('August 10, 2030') && free.text.includes('C$0.00'));
  assert.doesNotMatch(free.text,/July|paid in full/i);
  assert.equal((await owner(app,'draft',selection(p,another))).status,404);
  assert.deepEqual(totals(app),[3,3,3,5]);
});

test('job rollback, draft interruption and a lost acknowledgement are recoverable without a second booking or draft',async t=>{
  for (const slug of ['pine','lake']) {
    const app=await provision(t,slug),p=await publish(app);
    const claim=await form(app,p);
    app.storage.failOnce(/INSERT INTO camp_confirmation_jobs/);
    await submit(app,p,claim,'retry');
    assert.deepEqual(totals(app),[0,0,0,0]);
    app.storage.failOnce(/INSERT INTO camp_confirmation_drafts/);
    await submit(app,p,claim);
    assert.deepEqual(totals(app),[1,1,0,2]);
    const [r]=await list(app,p);
    assert.equal(r.confirmation,'pending');
    assert(r.confirmationIssue.includes('Retry'));
    assert.equal((await owner(app,'draft',selection(p,r))).status,409);
    assert.deepEqual((await ok(api(app,app.owner,'programmes'))).draftIssues,{[p.id]:1});
    const updated=await publish(app,{title:'Later price',priceCents:16000},p);
    await ok(owner(app,'withdraw',ref(updated)));
    app.restart();
    app.storage.failOnce(/UPDATE camp_confirmation_jobs SET/i);
    const lost=await retry(app,p,r);
    assert.equal(lost.registrations[0].confirmation,'pending');
    assert(lost.registrations[0].confirmationIssue.includes('saved'));
    assert.deepEqual(totals(app),[1,1,1,2]);
    const saved=app.store.get('SELECT * FROM camp_confirmation_drafts WHERE booking=?',r.bookingId);
    assert(saved.body.includes('C$90.50') && saved.subject.includes('Field skills'));
    app.restart();
    const attempts=await Promise.all([retry(app,p,r),retry(app,p,r),retry(app,p,r)]);
    assert(attempts.every(a=>a.registrations[0].confirmation==='draft'));
    assert.deepEqual(await preview(app,p,r).then(v=>v.text),saved.body);
    assert.deepEqual(app.store.get('SELECT * FROM camp_confirmation_drafts WHERE booking=?',r.bookingId),saved);
    assert.deepEqual(totals(app),[1,1,1,2]);
    assert.deepEqual(app.store.all('PRAGMA foreign_key_check'),[]);
  }
});

test('no registration evidence means no draft, even for a job that failed before composition',async t=>{
  const app=await provision(t,'pine'),p=await publish(app);
  const privateDate=(await ok(api(app,app.owner,'sessions/create',sessionInput()))).session;
  assert.deepEqual(totals(app),[0,0,0,0]);
  assert.equal((await owner(app,'retry-draft',{programmeId:p.id,bookingId:privateDate.id})).status,404);
  app.storage.failOnce(/INSERT INTO camp_confirmation_drafts/);
  await submit(app,p,await form(app,p));
  const [r]=await list(app,p);
  // Simulate a missing or unrelated intake record in this disposable store.
  app.store.run("UPDATE ol_event SET actor='manual' WHERE key=?",'registration:'+r.id);
  const failed=await retry(app,p,r);
  assert.equal(failed.registrations[0].confirmation,'pending');
  assert(failed.registrations[0].confirmationIssue.includes('verified'));
  assert.deepEqual(totals(app),[1,1,0,2]);
});

test('a delayed draft cannot be redirected to a different guardian or player',async t=>{
  const app=await provision(t,'lake'),p=await publish(app);
  app.storage.failOnce(/INSERT INTO camp_confirmation_drafts/);
  await submit(app,p,await form(app,p));
  const [r]=await list(app,p);
  const first=app.store.get('SELECT email FROM camp_families');
  app.store.run('UPDATE camp_families SET email=?','other@family.test');
  const mismatch=await retry(app,p,r);
  assert.equal(mismatch.registrations[0].confirmation,'pending');
  assert(mismatch.registrations[0].confirmationIssue.includes('verified'));
  assert.deepEqual(totals(app),[1,1,0,2]);
  app.store.run('UPDATE camp_families SET email=?',first.email);
  app.store.run('UPDATE camp_players SET name=?','Different Child');
  await retry(app,p,r);
  assert.deepEqual(totals(app),[1,1,0,2]);
  app.store.run('UPDATE camp_players SET name=?',family.player);
  await retry(app,p,r);
  assert.deepEqual(totals(app),[1,1,1,2]);
  assert.equal((await preview(app,p,r)).to,family.email);
});

test('a non-test domain cannot open a local draft mailbox or reach its storage',async ()=>{
  const {createStarter}=await import('../private-attendance/cloudflare/starter-worker.mjs');
  const {worker}=createStarter({...brand('pine'),siteUrl:'https://pine.example/'});
  let hits=0;
  const env={...settings('pine'),COACH_ORIGIN:'https://desk.pine.example',
    ATTENDANCE_COORDINATOR:{idFromName:()=>1,get:()=>({fetch:()=>{ hits++; return new Response('fixture'); }})}};
  const check=()=>worker.fetch(new Request(env.COACH_ORIGIN+'/workspace/api/bootstrap'),env);
  assert.equal((await check()).status,503);
  assert.equal(hits,0);
  env.CONFIRMATION_DRAFTS='disabled';
  assert.equal((await check()).status,200);
  assert.equal(hits,1);
});

test('activation is local only, with no backfill from old bookings, manual roster changes or billing events',async t=>{
  const env=settings('pine');
  delete env.CONFIRMATION_DRAFTS;
  const app=await provision(t,'pine',{env}),p=await publish(app);
  await submit(app,p,await form(app,p));
  const [old]=await list(app,p);
  assert.equal(old.confirmation,undefined);
  env.CONFIRMATION_DRAFTS='local';
  app.restart();
  app.storage.failOnce(/CREATE TABLE camp_confirmation_drafts/);
  assert.equal((await api(app,app.owner,'desk')).status,503);
  assert.equal(app.store.get("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'camp_confirmation_%'").n,0);
  app.restart();
  assert.equal((await owner(app,'retry-draft',selection(p,old))).status,404);
  assert.deepEqual(totals(app),[1,0,0,2]);
  const session=app.store.get('SELECT record FROM academy_programme_sessions WHERE programme=? LIMIT 1',p.id);
  app.store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','manual','owner','manual-roster-add',new Date().toISOString(),session.record,'{}');
  app.store.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','billing','owner','billing-update',new Date().toISOString(),old.bookingId,'{}');
  app.restart();
  assert.equal((await list(app,p))[0].confirmation,undefined);
  assert.deepEqual(totals(app),[1,0,0,2]);
  await submit(app,p,await form(app,p,{player:'Blair Reed',birthDate:'2021-07-09'}));
  const recent=(await list(app,p)).find(r=>r.id!==old.id);
  assert.equal(recent.confirmation,'draft');
  const draft=await preview(app,p,recent);
  env.CONFIRMATION_DRAFTS='disabled';
  app.restart();
  assert.equal((await owner(app,'draft',selection(p,recent))).status,404);
  assert.equal((await owner(app,'retry-draft',selection(p,recent))).status,404);
  assert.deepEqual(totals(app),[2,1,1,4]);
  env.CONFIRMATION_DRAFTS='local';
  app.restart();
  assert.deepEqual(await preview(app,p,recent),draft);
  assert.deepEqual(totals(app),[2,1,1,4]);
});
