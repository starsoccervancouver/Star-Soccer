// Restore each fictional academy onto a separate, empty SQLite store. All
// bookings come from the local signed parent form. No mailbox or network.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {academy,api,brand,digest,ok,provision,secret,settings}=require('./starter-fixture.cjs');
const {testBucket}=require('./offsite-bucket.cjs');

const owner=(app,path,data)=>ok(api(app,app.owner,path,data));
const desk=(app,user)=>ok(api(app,user,'desk'));
const record='programmes/record-payment',cancel='programmes/void-payment',mark='camp-attendance';
const payment=(booking,expectedVersion,amountCents,method)=>({
  ...booking,expectedVersion,amountCents,method,requestId:randomUUID()
});
const restore=(app,bytes,origin=app.origin,auth=app.operator)=>app.request('recovery/restore',{
  method:'POST',headers:{origin,'Content-Type':'application/octet-stream',...(auth?{Authorization:'Bearer '+auth}:{})},body:bytes
});
function trainingDay(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2030-07-09T12:17:00Z')});
}
async function ticket(app,url) {
  const page=await app.fetch(new Request(url));
  assert.equal(page.status,200);
  const value=/name="ticket" value="([^"]+)"/.exec(await page.text())?.[1];
  assert(value);
  return value;
}
function register(app,url,ticket) {
  return app.fetch(new Request(url,{method:'POST',headers:{
    origin:app.origin,'Content-Type':'application/x-www-form-urlencoded'
  },body:new URLSearchParams({
    ticket,player:'Jamie Vale',guardian:'Morgan Vale',email:'morgan@family.test',birthDate:'2020-06-01',consent:'yes'
  })}));
}
function records(app) {
  const tables=['camp_families','camp_players','camp_registration_requests','camp_bookings','camp_roster',
    'camp_confirmation_jobs','camp_confirmation_drafts','coach_assignments','desk_extra_seats','desk_seat_state',
    'desk_attendance','booking_payments','booking_payment_voids','ol_event','coach_notes','coach_plans','coach_tasks'];
  return Object.fromEntries(tables.map(name=>[name,app.store.all('SELECT * FROM '+name+' ORDER BY 1')]));
}

function simulateEnrollment(app) {
  app.store.run('INSERT INTO staff_passkeys VALUES(?,?,?,?,?,?)',secret(),app.owner.profile.email,
    secret(),0,'[]',new Date().toISOString());
}

async function fireScheduled(app,slug){
  const {createStarter}=await import('../private-attendance/cloudflare/starter-worker.mjs');
  const {worker}=createStarter(brand(slug));
  const tasks=[];
  app.restart();
  await worker.scheduled({scheduledTime:Date.now(),cron:'17 * * * *'},app.env,{waitUntil:task=>tasks.push(task)});
  await Promise.all(tasks);
}
// The production scheduler handler receives a synthetic event. Give the
// restore target the archive key, pin and storage binding only. No local
// fallback copy travels with it, even when retrying an interrupted restore.
async function schedule(app,slug,key){
  const bucket=testBucket(app.store.get('SELECT base FROM ol_import').base);
  Object.assign(app.env,{OFFSITE_BACKUPS:'hourly',ACADEMY_BACKUPS:bucket,ACADEMY_BACKUP_KEY:key});
  const archives=()=>[...bucket.objects.keys()].filter(k=>k.endsWith('.cdesk'));
  await fireScheduled(app,slug);
  assert.equal(archives().length,1);
  const [name]=archives(),body=Buffer.from(await (await bucket.get(name)).arrayBuffer());
  assert.equal(body.subarray(0,7).toString(),'CDESK01');
  for(const marker of [key,app.env.COOKIE_KEY,app.owner.token,'Jamie Vale','morgan@family.test','Guardian 0','@'+slug+'.test']){
    assert(!body.includes(marker));
    assert(!JSON.stringify(await bucket.head(name)).includes(marker));
  }
  await fireScheduled(app,slug);
  assert.deepEqual(archives(),[name]);
  assert.deepEqual(Buffer.from(await (await bucket.get(name)).arrayBuffer()),body);
  return {bucket,name,pin:digest(body),size:body.length};
}

async function fixture(t,slug,scheduled=false) {
  const {createBackup}=await import('../private-attendance/native-backup.mjs');
  const app=await provision(t,slug);
  const key=app.env.ACADEMY_BACKUP_KEY=secret();
  const terms={title:'Meadow skills',description:'Footwork',venue:'Meadow Field',timeZone:brand(slug).timeZone,
    dates:['2030-07-09','2030-07-11'],startTime:'15:00',endTime:'16:30',minAge:7,maxAge:12,priceCents:9050,capacity:7};
  const {programme:draft}=await owner(app,'programmes/save',{requestId:randomUUID(),expectedVersion:0,terms});
  const {programme:p}=await owner(app,'programmes/publish',{requestId:randomUUID(),expectedVersion:draft.version,id:draft.id});
  const originalTicket=await ticket(app,p.url);
  // Simulate loss of the acknowledgement after the single draft is saved.
  app.storage.failOnce(/UPDATE camp_confirmation_jobs SET status='draft'/);
  const submitted=await register(app,p.url,originalTicket);
  assert.equal(submitted.status,200);
  assert.match(await submitted.text(),/data-outcome="confirmed"/);
  const [entry]=(await owner(app,'programmes/registrations',{id:p.id})).registrations;
  assert.equal(entry.confirmation,'pending');
  const booking={programmeId:p.id,bookingId:entry.bookingId};
  const [today,later]=(await desk(app,app.owner)).sessions;
  const sessionId=today.id,email='coach@'+slug+'.test';
  await owner(app,'users/save',{email,name:'Field Coach',role:'coach'});
  await owner(app,'assign',{email,sessionId,assigned:true});
  const coach=app.auth.createVerifiedSession(email);
  const guest={sessionId,name:'Lee Hill',age:10,requestId:randomUUID()};
  await owner(app,'roster-add',guest);
  const {playerId,attendanceId}=today.players[0];
  await owner(app,'roster-remove',{sessionId:later.id,playerId,attendanceId:later.players[0].attendanceId,
    requestId:randomUUID(),expectedVersion:0});
  await ok(api(app,coach,'notes/save',{sessionId,playerId,body:'Work on first touch',category:'Technical'}));
  await ok(api(app,coach,'plans/save',{sessionId,content:{focus:'Receiving'},expectedVersion:0}));
  await ok(api(app,coach,'tasks/save',{sessionId,title:'Bring cones'}));
  const present={sessionId,playerId,attendanceId,requestId:randomUUID(),expectedVersion:0,status:'Present'};
  const clear={...present,requestId:randomUUID(),expectedVersion:1,status:'Not marked'};
  await ok(api(app,coach,mark,present));
  const cleared=await ok(api(app,coach,mark,clear));
  const first=payment(booking,0,2000,'cash');
  const cash=await owner(app,record,first);
  const second=payment(booking,1,7050,'e-transfer');
  assert.equal((await owner(app,record,second)).dueCents,0);
  const undo={...booking,requestId:randomUUID(),expectedVersion:2,paymentId:cash.payments[0].id,reason:'Duplicate entry'};
  const partial=await owner(app,cancel,undo);
  assert.equal(partial.dueCents,2000);

  // Give every credential table a distinct marker in the original database.
  const invite=await owner(app,'users/invite',{email});
  const oldToken=new URL(invite.url).hash.slice(8),browser=secret();
  const {challengeId}=await app.auth.registrationOptions({token:oldToken,browser});
  simulateEnrollment(app);
  app.store.run('INSERT INTO staff_recovery VALUES(?,?,?)',app.owner.profile.email,digest(secret()),
    app.owner.profile.sessionVersion);
  const saved=records(app);
  assert.equal(saved.camp_confirmation_drafts.length,1);
  const offsite=scheduled?await schedule(app,slug,key):null;
  const bytes=offsite?undefined:await createBackup({store:app.store,key});
  if(!offsite){
    assert(bytes instanceof Uint8Array && bytes.byteLength>0);
    const raw=Buffer.from(bytes);
    for (const text of [key,app.env.COOKIE_KEY,oldToken,'Jamie Vale','morgan@family.test',booking.bookingId])
      assert(!raw.includes(text));
  }
  assert.deepEqual(records(app),saved);
  return {app,slug,key,bytes,offsite,booking,p,originalTicket,email,coach,guest,present,clear,cleared,first,second,undo,partial,
    saved,oldToken,browser,challengeId};
}

async function target(t,f,{slug=f.slug,key=f.key,bytes=f.bytes,storage,until=Date.now()+15*60000}={}) {
  const token=secret(),operator=secret();
  const env={...settings(slug,token),PARENT_REGISTRATION_ENABLED:'false',
    ACADEMY_BACKUP_KEY:key,RESTORE_SHA256:f.offsite?.pin??digest(bytes),RESTORE_UNTIL:String(until),
    ...(f.offsite?{ACADEMY_BACKUPS:f.offsite.bucket,RESTORE_OBJECT:f.offsite.name,RESTORE_AUTH_HASH:digest(operator)}:{})};
  const app=await academy(slug,{token,env,storage});
  if(f.offsite)app.operator=operator;
  t.after(app.close);
  return app;
}
async function blocked(app,request) {
  const before=app.storage.changes();
  const schema=()=>app.storage.sql.exec('SELECT name,sql FROM sqlite_master ORDER BY name').toArray();
  const initial=schema();
  const response=await request();
  assert(!response.ok);
  assert.doesNotMatch(await response.text(),/Jamie Vale|morgan@family|bookingId|amountCents|staff_passkeys/);
  assert.equal(app.storage.changes(),before);
  assert.deepEqual(schema(),initial);
}
async function recover(t,f) {
  const app=await target(t,f);
  await blocked(app,()=>app.request('desk'));
  await blocked(app,()=>app.fetch(new Request(f.p.url)));
  // Fail the last write. A restart must find neither a partial installation
  // nor an acknowledgement that would turn the next upload into a replay.
  app.storage.failOnce(/INSERT INTO academy_restore_receipt/);
  assert.equal((await restore(app,f.bytes)).status,409);
  assert.deepEqual(app.storage.sql.exec('SELECT name FROM sqlite_master').toArray(),[]);
  app.restart();
  assert.deepEqual(await ok(restore(app,f.bytes)),{restored:true,replay:false});
  const committed=app.storage.changes();
  for (const restart of [false,true]) {
    if (restart) app.restart();
    assert.deepEqual(await ok(restore(app,f.bytes)),{restored:true,replay:true});
    assert.equal(app.storage.changes(),committed);
    await blocked(app,()=>api(app,f.app.owner,'programmes'));
    await blocked(app,()=>app.fetch(new Request(f.p.url)));
  }
  const {env,token,storage}=app;
  delete env.RESTORE_SHA256;
  delete env.RESTORE_UNTIL;
  delete env.RESTORE_OBJECT;
  delete env.RESTORE_AUTH_HASH;
  delete env.ACADEMY_BACKUPS;
  env.PARENT_REGISTRATION_ENABLED='true';
  app.restart();
  const recovered=await provision(t,f.slug,{env,token,storage});
  await blocked(recovered,()=>restore(recovered,f.bytes));
  return recovered;
}

for(const scheduled of [false,true]) test((scheduled?'Offsite':'Manual')+' recovery preserves the pending draft, roster, void and partial balance while dropping sign-in credentials',async t=>{
  trainingDay(t);
  for (const slug of ['pine','lake']) {
    const f=await fixture(t,slug,scheduled);
    const {saved,booking,p,partial}=f;
    const assigned=(await desk(f.app,f.coach)).sessions;
    f.app.close();
    const app=await recover(t,f);
    assert.deepEqual(records(app),saved);
    assert.equal(app.store.get('SELECT count(*) AS n FROM staff_passkeys').n,0);
    assert.equal(app.store.get('SELECT count(*) AS n FROM staff_recovery').n,0);
    assert.equal(app.store.get('SELECT count(*) AS n FROM staff_challenges').n,0);
    assert.equal(app.store.get('SELECT count(*) AS n FROM staff_sessions').n,1); // New fixture owner only.
    assert.deepEqual(app.store.all('SELECT token_hash FROM staff_invites').map(r=>r.token_hash),[digest(app.token)]);
    for (const session of [f.app.owner,f.coach]) assert.equal((await api(app,session,'desk')).status,401);
    for (const token of [f.oldToken,f.app.token])
      await assert.rejects(app.auth.registrationOptions({token,browser:f.browser}),/INVITE_EXPIRED/);
    await assert.rejects(app.auth.verifyRegistration({challengeId:f.challengeId,browser:f.browser,response:{}}),/SIGN_IN_EXPIRED/);
    assert.equal((await app.auth.registrationOptions({token:app.token,browser:secret()})).email,app.owner.profile.email);
    const coach=app.auth.createVerifiedSession(f.email);
    assert.deepEqual((await desk(app,coach)).sessions,assigned);
    assert.deepEqual(await owner(app,'roster-add',f.guest),{saved:true,replay:true});
    for (const command of [f.present,f.clear])
      assert.deepEqual(await ok(api(app,coach,mark,command)),{...f.cleared,replay:true});
    for (const [path,command] of [[record,f.first],[record,f.second],[cancel,f.undo]])
      assert.deepEqual(await owner(app,path,command),{...partial,replay:true});
    assert.deepEqual(records(app),saved);

    const settle=payment(booking,3,2000,'cash');
    const full=await owner(app,record,settle);
    assert.deepEqual([full.paidCents,full.dueCents,full.payments.length],[9050,0,3]);
    app.restart();
    assert.deepEqual(await owner(app,record,settle),{...full,replay:true});
    assert.equal((await owner(app,'programmes')).programmes[0].url,p.url);
    assert.notEqual(app.env.COOKIE_KEY,f.app.env.COOKIE_KEY);
    assert.equal((await register(app,p.url,f.originalTicket)).status,403);
    const repeated=await register(app,p.url,await ticket(app,p.url));
    assert.equal(repeated.status,200);
    assert.match(await repeated.text(),/data-outcome="received"/);
    for (let n=0;n<2;n++) await owner(app,'programmes/retry-draft',booking);
    const {registrations}=await owner(app,'programmes/registrations',{id:p.id});
    assert.equal(registrations.length,1);
    assert.equal(registrations[0].confirmation,'draft');
    assert.deepEqual(registrations[0].balance,{paidCents:9050,dueCents:0,version:4});
    const final=records(app);
    assert.deepEqual(final.camp_confirmation_drafts,saved.camp_confirmation_drafts);
    assert.deepEqual(final.camp_confirmation_jobs.map(row=>({...row})),[{...saved.camp_confirmation_jobs[0],status:'draft'}]);
    for (const name of ['camp_registration_requests','camp_bookings','camp_roster','desk_extra_seats','booking_payment_voids'])
      assert.deepEqual(final[name],saved[name]);
    assert.equal(final.booking_payments.length,3);
    assert.deepEqual(app.store.all('PRAGMA foreign_key_check'),[]);
    assert.equal(app.store.get('PRAGMA integrity_check').integrity_check,'ok');
  }
});

test('recovery refuses another academy, wrong key, changed bytes, stale authorisation and populated targets before writing',async t=>{
  trainingDay(t);
  const {createBackup}=await import('../private-attendance/native-backup.mjs');
  const pine=await fixture(t,'pine'),lake=await fixture(t,'lake');
  for (const [f,other] of [[pine,lake],[lake,pine]]) {
    const mutated=Uint8Array.from(f.bytes);
    mutated[Math.floor(mutated.length/2)]^=1;
    for (const options of [{slug:other.slug},{key:other.key},{until:Date.now()-1},{bytes:mutated}]) {
      const app=await target(t,f,options);
      await blocked(app,()=>restore(app,options.bytes||f.bytes));
    }
    const fresh=await target(t,f);
    // A second valid archive with the same academy key still needs its own approval.
    const replacement=await createBackup({store:f.app.store,key:f.key});
    assert.notEqual(digest(replacement),digest(f.bytes));
    await blocked(fresh,()=>restore(fresh,replacement));
    await blocked(fresh,()=>restore(fresh,mutated));
    await blocked(fresh,()=>restore(fresh,f.bytes,other.app.origin));
    assert.deepEqual(await ok(restore(fresh,f.bytes)),{restored:true,replay:false});
    const populated=await target(t,f,{storage:f.app.storage});
    await blocked(populated,()=>restore(populated,f.bytes));
    assert.deepEqual(records(f.app),f.saved);
    f.app.store.run("DELETE FROM ol_event WHERE action='payment-voided'");
    await assert.rejects(createBackup({store:f.app.store,key:f.key}),/ACADEMY_BACKUP_REJECTED/);
  }
});

test('pinned remote recovery refuses crossed bindings, stale approvals, wrong keys and damaged objects with no local fallback',async t=>{
  trainingDay(t);
  const pine=await fixture(t,'pine',true),lake=await fixture(t,'lake',true);
  assert.notEqual(pine.offsite.name,lake.offsite.name);
  for(const [f,other] of [[pine,lake],[lake,pine]]) {
    const {bucket,name,pin}=f.offsite;
    const original=bucket.objects.get(name);
    const file=Buffer.from(original.bytes);
    const candidate=async (overrides={})=>{
      const dest=await target(t,f);
      Object.assign(dest.env,overrides);
      return dest;
    };
    for(const input of [
      {ACADEMY_BACKUPS:other.offsite.bucket},
      {ACADEMY_BACKUP_KEY:other.key},
      {RESTORE_SHA256:other.offsite.pin},
      {RESTORE_OBJECT:other.offsite.name},
      {RESTORE_AUTH_HASH:undefined},
      {RESTORE_UNTIL:String(Date.now()-1)},
    ]) {
      const app=await candidate(input);
      await blocked(app,()=>restore(app));
    }
    const swapped=await target(t,f,{slug:other.slug});
    await blocked(swapped,()=>restore(swapped));
    const restricted=await candidate();
    for(const grant of [null,secret(),restricted.token,f.key])
      await blocked(restricted,()=>restore(restricted,undefined,restricted.origin,grant));
    await blocked(restricted,()=>restore(restricted,undefined,other.app.origin));
    await blocked(restricted,()=>restore(restricted,file));
    const misplaced=testBucket(other.app.store.get('SELECT base FROM ol_import').base);
    misplaced.objects.set(name,original);
    const wrongMarker=await candidate({ACADEMY_BACKUPS:misplaced});
    await blocked(wrongMarker,()=>restore(wrongMarker));
    // Even a failed remote read cannot authorize an inline file instead.
    bucket.objects.delete(name);
    const missing=await candidate();
    await blocked(missing,()=>restore(missing));
    await blocked(missing,()=>restore(missing,file));
    bucket.objects.set(name,original);
    original.bytes[original.size-1]^=1;
    const damaged=await candidate();
    await blocked(damaged,()=>restore(damaged));
    original.bytes[original.size-1]^=1;
    assert.equal(digest(original.bytes),pin);
    const occupied=await target(t,f,{storage:f.app.storage});
    await blocked(occupied,()=>restore(occupied));
    assert.deepEqual(records(f.app),f.saved);
    const restored=await candidate();
    assert.deepEqual(await ok(restore(restored)),{restored:true,replay:false});
    assert.deepEqual(original.bytes,file);
  }
});

test('downloads, code issue and staff replacement require a fresh owner verification for that action',async t=>{
  for(const slug of ['pine','lake']){
    const app=await provision(t,slug);
    const auth='recovery/authorize';
    const session=app.owner;
    await blocked(app,()=>api(app,session,auth,{action:'backup'}));
    for(const key of [secret(),app.env.COOKIE_KEY,'a'.repeat(43)]){
      app.env.ACADEMY_BACKUP_KEY=key;
      app.restart();
      const enabled=key!==app.env.COOKIE_KEY && key!== 'a'.repeat(43);
      const data=await desk(app,session);
      assert.equal(data.backupEnabled,enabled);
      assert.equal(data.recoveryReady,false);
      await blocked(app,()=>api(app,session,'recovery/backup',{challengeId:secret(),response:{}}));
    }
    app.env.ACADEMY_BACKUP_KEY=secret();
    app.restart();
    for(const role of ['coach','admin','super_admin']){
      const email=role+'@'+slug+'.test';
      await owner(app,'users/save',{name:'Staff Member',role,email});
      const staff=app.auth.createVerifiedSession(email);
      const data=await desk(app,staff);
      assert(!('backupEnabled' in data || 'recoveryReady' in data));
      for(const action of ['backup','issue','replace']){
        const target=action==='replace'?{email}:{};
        await blocked(app,()=>api(app,staff,auth,{action,...target}));
        await blocked(app,()=>api(app,staff,'recovery/'+action,{challengeId:secret(),response:{},...target}));
      }
    }
    for(const action of ['backup','issue','replace']){
      const target=action==='replace'?{email:'coach@'+slug+'.test'}:{};
      await blocked(app,()=>api(app,session,auth,{action,...target},{'X-CSRF-Token':'invalid'}));
      await blocked(app,()=>api(app,session,'recovery/'+action,{challengeId:secret(),response:{},...target}));
    }
  }
});

test('previous and current hourly recovery points retain their own balances, marks and draft status',async t=>{
  trainingDay(t);
  for(const slug of ['pine','lake']){
    const f=await fixture(t,slug,true);
    const {app,offsite:{bucket,name,pin}}=f;
    t.mock.timers.tick(3600000);
    const settle=payment(f.booking,3,2000,'cash');
    const present={...f.present,requestId:randomUUID(),expectedVersion:2};
    assert.equal((await owner(app,record,settle)).dueCents,0);
    assert.equal((await ok(api(app,f.coach,mark,present))).status,'Present');
    await owner(app,'programmes/retry-draft',f.booking);
    const next=records(app);
    assert.equal(next.camp_confirmation_jobs[0].status,'draft');
    assert.deepEqual(next.camp_confirmation_drafts,f.saved.camp_confirmation_drafts);
    await fireScheduled(app,slug);
    const names=[...bucket.objects.keys()].filter(k=>k.endsWith('.cdesk'));
    assert.equal(names.length,2);
    assert.equal(digest(bucket.objects.get(name).bytes),pin);
    const later=names.find(k=>k!==name);
    const latest={bucket,name:later,pin:digest(bucket.objects.get(later).bytes)};
    assert.notEqual(pin,latest.pin);
    app.close();
    // Supply a real object with a real digest from the wrong hour.
    const mismatched=await target(t,{...f,offsite:{...latest,pin}});
    await blocked(mismatched,()=>restore(mismatched));
    for(const [offsite,expected,due] of [[f.offsite,f.saved,2000],[latest,next,0]]){
      const recovered=await recover(t,{...f,offsite});
      assert.deepEqual(records(recovered),expected);
      const details=await owner(recovered,'programmes/payments',f.booking);
      assert.equal(details.dueCents,due);
      assert.equal(digest(bucket.objects.get(offsite.name).bytes),offsite.pin);
    }
  }
});

test('file check works without a mailbox, fails closed on incompatible schema and rechecks the installation identity',async t=>{
  const {createBackup}=await import('../private-attendance/native-backup.mjs');
  const {verifyArchive}=await import('../scripts/check-academy-backup.mjs');
  for(const slug of ['pine','lake']){
    const token=secret(),key=secret();
    const env={...settings(slug,token),ACADEMY_BACKUP_KEY:key,CONFIRMATION_DRAFTS:'disabled'};
    const {store}=await provision(t,slug,{env,token});
    const bytes=await createBackup({store,key});
    const club=brand(slug);
    const report=await verifyArchive({club,env,bytes});
    assert.equal(report.sha256,digest(bytes));
    assert.equal(report.counts.staff,1);
    assert.equal(report.counts.drafts,0);
    for(const mismatch of [{CLUB_ID:'another-club'},{COACH_OWNER_EMAIL:'another@'+slug+'.test'},
      {COACH_ORIGIN:'https://other.'+slug+'.test'},{ACADEMY_BACKUP_KEY:secret()}]){
      await assert.rejects(verifyArchive({club,env:{...env,...mismatch},bytes}));
    }
    store.run('CREATE TABLE new_feature (id TEXT PRIMARY KEY)');
    await assert.rejects(createBackup({store,key}),/ACADEMY_BACKUP_REJECTED/);
  }
});

for(const scheduled of [false,true]) test((scheduled?'Offsite':'Manual')+' recovery of a full five-day camp keeps all 120 marks, 24 original drafts and 24 booking balances across repeated recovery',async t=>{
  trainingDay(t);
  const {createBackup}=await import('../private-attendance/native-backup.mjs');
  const {verifyArchive}=await import('../scripts/check-academy-backup.mjs');
  for(const slug of ['pine','lake']){
    const app=await provision(t,slug);
    const key=secret();
    simulateEnrollment(app);
    const dates=['2030-07-10','2030-07-11','2030-07-12','2030-07-13','2030-07-14'];
    const terms={title:'Summer training',description:'Passing and movement',venue:'Club Field',timeZone:brand(slug).timeZone,
      dates,startTime:'09:00',endTime:'11:00',minAge:7,maxAge:12,priceCents:9000,capacity:24};
    const {programme:d}=await owner(app,'programmes/save',{requestId:randomUUID(),expectedVersion:0,terms});
    const {programme:p}=await owner(app,'programmes/publish',{requestId:randomUUID(),expectedVersion:d.version,id:d.id});
    for(let i=0;i<24;i++){
      const response=await app.fetch(new Request(p.url,{method:'POST',headers:{
        origin:app.origin,'Content-Type':'application/x-www-form-urlencoded'
      },body:new URLSearchParams({ticket:await ticket(app,p.url),guardian:'Guardian '+i,player:'Player '+i,
        email:'adult'+i+'@'+slug+'.test',birthDate:'2020-06-01',consent:'yes'})}));
      assert.match(await response.text(),/data-outcome="confirmed"/);
    }
    const summary=()=>owner(app,'programmes/registrations',{id:p.id});
    const pay=(await summary()).registrations.map(({bookingId},i)=>
      payment({programmeId:p.id,bookingId},0,i%2?9000:2500,i%2?'cash':'e-transfer'));
    assert.equal(pay.length,24);
    for(const command of pay)await owner(app,record,command);
    const marks=[];
    for(const day of (await desk(app,app.owner)).sessions){
      t.mock.timers.setTime(Date.parse(day.date+'T19:17:00Z'));
      app.owner=app.auth.createVerifiedSession(app.env.COACH_OWNER_EMAIL);
      for(const [i,player] of day.players.entries()){
        const command={requestId:randomUUID(),sessionId:day.id,playerId:player.playerId,
          attendanceId:player.attendanceId,expectedVersion:0,status:i%4?'Present':'Absent'};
        await owner(app,mark,command);
        marks.push(command);
      }
    }
    assert.equal(marks.length,120);
    const initial=records(app),balances=await summary();
    assert.equal(initial.camp_confirmation_drafts.length,24);
    const offsite=scheduled?await schedule(app,slug,key):null;
    const bytes=offsite?undefined:await createBackup({store:app.store,key});
    assert.deepEqual(records(app),initial);
    app.close();
    const result=await recover(t,{app,slug,key,bytes,offsite,p});
    assert.deepEqual(records(result),initial);
    for(const command of pay)assert((await owner(result,record,command)).replay);
    for(const [i,command] of marks.entries()){
      if(i%40===0)result.restart();
      assert((await owner(result,mark,command)).replay);
    }
    assert.deepEqual(await owner(result,'programmes/registrations',{id:p.id}),balances);
    assert.deepEqual(records(result),initial);
    const again=await createBackup({store:result.store,key});
    const {counts}=await verifyArchive({club:brand(slug),env:result.env,bytes:again});
    assert.deepEqual([counts.bookings,counts.attendance,counts.drafts,counts.payments],[24,120,24,24]);
    t.diagnostic(slug+' five-day '+(scheduled?'offsite':'manual')+' snapshot bytes '+(offsite?.size??bytes.length));
    t.mock.timers.setTime(Date.parse('2030-07-09T12:17:00Z'));
  }
});
