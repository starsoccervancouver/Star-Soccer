// Local SQLite-only tests. Every payment is a synthetic ledger entry.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {brand,settings,localStorage}=require('./starter-fixture.cjs');

const payment=(ref,amountCents=9050,expectedVersion=0,method='cash')=>({
  ...ref,requestId:randomUUID(),expectedVersion,amountCents,method
});
const correction=(ref,paymentId,expectedVersion,reason='Entered twice')=>({
  ...ref,requestId:randomUUID(),paymentId,expectedVersion,reason
});
const none={version:0,paidCents:0,dueCents:9050};
async function fixture(t,slug='pine') {
  const {initializeNativeStarter}=await import('../private-attendance/native-starter.mjs');
  const {durableSqliteStore}=await import('../private-attendance/cloudflare/storage.mjs');
  const storage=localStorage(),store=durableSqliteStore(storage);
  t.after(storage.close);
  const env=settings(slug),club=brand(slug);
  const clock=()=>new Date('2029-02-28T12:00:00Z');
  const config={store,clock,clubId:env.CLUB_ID,clubSite:club.siteUrl,timeZone:club.timeZone,
    origin:env.COACH_ORIGIN,ownerEmail:env.COACH_OWNER_EMAIL,ownerName:env.COACH_OWNER_NAME,confirmationClub:club};
  const start=()=>initializeNativeStarter(config);
  const desk=start(),owner=desk.coaches.actor(env.COACH_OWNER_EMAIL);
  const command=p=>({requestId:randomUUID(),...(p?{id:p.id}:{}),expectedVersion:p?.version||0});
  const terms={title:'Camp skills',description:'Games',venue:'North Field',timeZone:club.timeZone,
    dates:['2030-07-09','2030-07-11'],startTime:'09:30',endTime:'11:00',minAge:7,maxAge:12,priceCents:9050,capacity:8};
  const publish=(overrides={},prior)=>{
    const draft=desk.programmes.save(owner,{...command(prior),terms:{...terms,...overrides}}).programme;
    return desk.programmes.publish(owner,command(draft)).programme;
  };
  const list=p=>desk.registrations.list(owner,p.id);
  const book=(p,player='Alex Reed')=>{
    const result=desk.registrations.submit(p.token,{requestId:randomUUID(),version:p.version,guardian:'Drew Reed',
      email:'drew@family.test',player,birthDate:'2020-07-07',consent:'yes'});
    assert.equal(result.status,'confirmed');
    const registration=list(p).registrations.find(r=>r.player===player);
    return {programmeId:p.id,bookingId:registration.bookingId};
  };
  const camp=publish(),ref=book(camp);
  const mailbox=()=>store.all('SELECT * FROM camp_confirmation_drafts ORDER BY booking');
  return {store,storage,start,...desk,owner,publish,book,list,camp,ref,mailbox};
}

test('partial and final payments cover one accepted package with no extra draft or per-date charge in either academy',async t=>{
  for (const slug of ['pine','lake']) {
    const {store,storage,start,payments,owner,ref,camp,book,publish,list,mailbox}=await fixture(t,slug);
    // Two separate siblings, then a new price for future bookings.
    const sibling=book(camp,'Jamie Reed');
    const next=publish({priceCents:12200},camp);
    const later=book(next,'Charlie Reed');
    const original=mailbox();
    assert.equal(original.length,3);
    assert.equal(payments.details(owner,later).dueCents,12200);
    assert.deepEqual(payments.balanceForBooking(ref.bookingId),none);
    const first=payment(ref,2301);
    const partial=payments.record(owner,first);
    assert.deepEqual([partial.paidCents,partial.dueCents,partial.version,partial.replay],[2301,6749,1,false]);
    assert.equal(partial.payments[0].method,'cash');
    assert.equal(partial.payments[0].recordedAt,'2029-02-28T12:00:00.000Z');
    const remaining=payment(ref,6749,1,'e-transfer');
    const full=payments.record(owner,remaining);
    assert.deepEqual([full.paidCents,full.dueCents,full.version],[9050,0,2]);
    assert.deepEqual(full.payments.map(r=>r.amountCents),[6749,2301]);
    assert.deepEqual(full.payments.map(r=>r.method),['e-transfer','cash']);
    const restarted=start().payments;
    const before=storage.changes();
    for (const input of [first,remaining]) assert.deepEqual(restarted.record(owner,input),{...full,replay:true});
    assert.equal(storage.changes(),before);
    assert.deepEqual(restarted.balanceForBooking(sibling.bookingId),none);
    const report=restarted.withBalances(owner,camp.id,list(camp));
    assert.deepEqual(report.registrations.find(r=>r.bookingId===ref.bookingId).balance,{version:2,paidCents:9050,dueCents:0});
    assert.deepEqual(report.registrations.find(r=>r.bookingId===sibling.bookingId).balance,none);
    assert.deepEqual(mailbox(),original);
    assert.equal(store.get('SELECT count(*) AS n FROM camp_roster').n,6);
    assert.deepEqual(store.all('PRAGMA foreign_key_check'),[]);
  }
});

test('voids retain original receipts, restore only that balance and cannot be repeated or applied to another booking',async t=>{
  const {store,payments,owner,ref,camp,book,mailbox,start}=await fixture(t);
  const sibling=book(camp,'Blair Reed'),original=mailbox();
  const first=payment(ref,7010),partial=payments.record(owner,first);
  const paid=payments.record(owner,payment(ref,2040,1,'e-transfer'));
  const receipt=partial.payments[0];
  assert.throws(()=>payments.void(owner,correction(sibling,receipt.id,0)),{code:'PAYMENT_NOT_FOUND'});
  assert.throws(()=>payments.void(owner,correction(ref,receipt.id,1)),{code:'PAYMENT_CHANGED'});
  const action=correction(ref,receipt.id,2,'Wrong receipt');
  const result=payments.void(owner,action);
  assert.deepEqual([result.paidCents,result.dueCents,result.version],[2040,7010,3]);
  assert.deepEqual(result.payments[0],paid.payments[0]);
  assert.deepEqual(result.payments[1],{...receipt,voidedAt:'2029-02-28T12:00:00.000Z',reason:'Wrong receipt'});
  const restarted=start().payments;
  assert.deepEqual(restarted.void(owner,action),{...result,replay:true});
  assert.throws(()=>restarted.void(owner,{...action,reason:'Different reason'}),{code:'PAYMENT_REQUEST_REUSED'});
  assert.throws(()=>restarted.void(owner,correction(ref,receipt.id,3)),{code:'PAYMENT_CHANGED'});
  assert.throws(()=>restarted.record(owner,payment(ref,7010,1)),{code:'PAYMENT_CHANGED'});
  const corrected=restarted.record(owner,payment(ref,7010,3,'e-transfer'));
  assert.equal(corrected.dueCents,0);
  assert.equal(corrected.payments.length,3);
  assert.deepEqual(restarted.void(owner,action),{...corrected,replay:true});
  assert.deepEqual(restarted.record(owner,first),{...corrected,replay:true});
  assert.equal(store.get('SELECT count(*) AS n FROM booking_payment_voids').n,1);
  const audit=store.all("SELECT * FROM ol_event WHERE key GLOB 'payment:*'");
  assert.equal(audit.length,4);
  assert(!JSON.stringify(audit).includes(action.reason));
  assert.deepEqual(mailbox(),original);
});

test('stale and malformed writes, duplicate commands, overpayments and free camps leave no extra entries',async t=>{
  const {payments,storage,owner,ref,publish,book}=await fixture(t);
  const free=book(publish({title:'Free camp',dates:['2030-08-09'],priceCents:0}));
  const first=payment(ref,2000);
  const receipt=payments.record(owner,first).payments[0];
  const before=storage.changes();
  assert.throws(()=>payments.record(owner,payment(free,1)),{code:'PAYMENT_EXCEEDS_BALANCE'});
  assert.throws(()=>payments.record(owner,payment(ref,2000)),{code:'PAYMENT_CHANGED'});
  assert.throws(()=>payments.record(owner,payment(ref,7051,1)),{code:'PAYMENT_EXCEEDS_BALANCE'});
  for (const patch of [{method:'e-transfer'},{amountCents:2010},{expectedVersion:1},{...free}])
    assert.throws(()=>payments.record(owner,{...first,...patch}),{code:'PAYMENT_REQUEST_REUSED'});
  for (const amountCents of [-1,0,0.9,NaN,Infinity,100000001,null,'100',1e18])
    assert.throws(()=>payments.record(owner,{...first,amountCents}),{code:'INVALID_PAYMENT'});
  for (const patch of [{method:'card'},{method:'Cash'},{requestId:'bad'},{expectedVersion:-1},{expectedVersion:'1'},
    {expectedVersion:1.5},{priceCents:10},{playerId:ref.bookingId},{recordedAt:'2029-01-01'},{paid:true}])
    assert.throws(()=>payments.record(owner,{...first,...patch}),{code:'INVALID_PAYMENT'});
  for (const reason of ['',null,' ','\nWrong','<script>','x'.repeat(201)])
    assert.throws(()=>payments.void(owner,correction(ref,receipt.id,1,reason)),{code:'INVALID_VOID_REASON'});
  assert.throws(()=>payments.void(owner,{...correction(ref,receipt.id,1),requestId:first.requestId}),{code:'PAYMENT_REQUEST_REUSED'});
  assert.equal(storage.changes(),before);
  assert.equal(payments.details(owner,ref).payments.length,1);
});

test('payment access rejects forged owner claims, foreign references and unverified booking terms',async t=>{
  const {store,payments,coaches,owner,ref,camp,publish,list}=await fixture(t);
  const foreign=await fixture(t,'lake');
  const other=publish({title:'Another camp',dates:['2030-09-01']});
  const input=payment(ref);
  const receipt=payments.record(owner,input).payments[0];
  assert.throws(()=>payments.record({...owner,sessionVersion:owner.sessionVersion+1},input),{code:'OWNER_ONLY'});
  assert.throws(()=>payments.record(null,input),{code:'OWNER_ONLY'});
  for (const role of ['coach','admin','super_admin']) {
    const email=role+'@pine.test';
    coaches.saveUser(owner,{email,name:'Staff Member',role});
    const actor={...coaches.actor(email),role:'owner'};
    for (const fn of [()=>payments.details(actor,ref),()=>payments.withBalances(actor,camp.id,list(camp)),
      ()=>payments.record(actor,input),()=>payments.void(actor,correction(ref,receipt.id,1))])
      assert.throws(fn,{code:'OWNER_ONLY'});
  }
  for (const wrong of [foreign.ref,{...ref,programmeId:other.id},{...ref,bookingId:foreign.ref.bookingId}]) {
    assert.throws(()=>payments.details(owner,wrong),{code:'PAYMENT_NOT_FOUND'});
    assert.throws(()=>payments.record(owner,payment(wrong)),{code:'PAYMENT_NOT_FOUND'});
    assert.throws(()=>payments.void(owner,correction(wrong,receipt.id,1)),{code:'PAYMENT_NOT_FOUND'});
  }
  store.run('UPDATE camp_bookings SET price_cents=9 WHERE id=?',ref.bookingId);
  assert.throws(()=>payments.details(owner,ref),{code:'PAYMENT_UNAVAILABLE'});
  store.run("UPDATE camp_registration_requests SET status='review'");
  assert.throws(()=>payments.details(owner,ref),{code:'PAYMENT_NOT_FOUND'});
});

test('record and void interruptions roll back ledger and command together, then retry once',async t=>{
  const {payments,owner,ref,store,storage,start}=await fixture(t);
  const first=payment(ref);
  storage.failOnce(/INSERT INTO ol_event/);
  assert.throws(()=>payments.record(owner,first),/Simulated interruption/);
  assert.deepEqual(payments.balanceForBooking(ref.bookingId),none);
  const paid=start().payments.record(owner,first);
  const action=correction(ref,paid.payments[0].id,1);
  storage.failOnce(/INSERT INTO ol_event/);
  assert.throws(()=>payments.void(owner,action),/Simulated interruption/);
  assert.deepEqual(payments.details(owner,ref).payments,paid.payments);
  const corrected=start().payments.void(owner,action);
  assert.equal(corrected.dueCents,9050);
  assert.equal(corrected.version,2);
  assert.equal(store.get("SELECT count(*) AS n FROM ol_event WHERE key GLOB 'payment:*'").n,2);
  assert.throws(()=>payments.record(owner,payment(ref)),{code:'PAYMENT_CHANGED'});
});

test('incomplete schema and missing payment tables after a recorded entry fail closed',async t=>{
  const {store,payments,owner,ref,start}=await fixture(t);
  payments.record(owner,payment(ref,100));
  store.run('DROP TABLE booking_payment_voids');
  assert.throws(start,/CLUB_STORE_MISMATCH/);
  store.run('DROP TABLE booking_payments');
  assert.throws(start,/CLUB_STORE_MISMATCH/);
});
