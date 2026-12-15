const {test}=require('node:test');
const assert=require('node:assert/strict');

const {rec,day,fixture}=require('./daily-ledger-fixture.cjs');
test('current guardian, linked player, day and exact references find only this academy’s records',async t=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {ledgerQuery,importSnapshot,nativeId}=await import('../private-attendance/native-ledger.mjs');
 for(const name of ['Pine','Lake']){
  const db=openStore();t.after(()=>db.close());importSnapshot(db,fixture(name));
  const owner={role:'owner'},other=name==='Pine'?'Lake':'Pine';
  function search(search,kind='Payments',status='',actor=owner){
   return ledgerQuery(db,actor,{view:'list',search,kind,status},day).items.map(r=>r.label).sort();
  }
  assert.deepEqual(search(name+' cote'),['Payments 5','Payments 7']);
  assert.deepEqual(search('Robin'),['Payments 5','Payments 7']);
  assert.deepEqual(search('Robin','Payments','Verified'),['Payments 5']);
  assert.deepEqual(search('pay-q7'),['Payments 5']);
  assert.deepEqual(search('pay-q'),[]);
  assert.deepEqual(search('private text'),[]);
  assert.deepEqual(search(day),['Payments 5']);
  assert.deepEqual(search('BOOK-Q7','Bookings'),['Bookings 4']);
  assert.deepEqual(search(name+' Côté','Bookings'),['Bookings 4']);
  assert.deepEqual(search(other),[]);
  assert.throws(()=>search('Robin','Payments','',{role:'coach'}),/OWNER_ONLY/);
  assert.throws(()=>ledgerQuery(db,owner,{view:'record',id:nativeId(other,'Payments',rec(5))},day),/NOT_FOUND/);
  const changes=()=>db.get('SELECT total_changes() n').n;
  db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','edit','owner','family-contact-updated',day,nativeId(name,'Families',rec(1)),JSON.stringify({after:{name:'Updated guardian',email:'',phone:''}}));
  const before=changes();assert.deepEqual(search('Côté'),[]);assert.equal(search('Updated guardian').length,2);
  assert.equal(changes(),before);
  const {createNativeWorkerRouting}=await import('../private-attendance/native-worker-routing.mjs');
  const route=createNativeWorkerRouting(db,()=>day,{baseId:name});
  const query=baseId=>route.call('ledger-query',{actor:owner,baseId,input:{view:'list',kind:'Payments',search:'Robin'}});
  assert.equal((await query(name)).items.length,2);
  await assert.rejects(query(other),/SOURCE_MISMATCH/);
  await assert.rejects(query(undefined),/SOURCE_MISMATCH/);
 }
});
test('specific review targets survive sign-in and cannot redirect to a different field or site',async()=>{
 const {coachReturnFragment}=await import('../private-attendance/coach-path.mjs');
 for(const target of ['families&family='+rec(1)+'&field=email','ledger&booking='+rec(4),
  'plan&session='+rec(3)+'&section=attendance&seat='+rec(4),'books&balance=family-'+rec(1)+'&receipt='+rec(5)]){
  const hash='#view='+target;
  assert.equal(coachReturnFragment(hash),hash);
  assert.equal(coachReturnFragment(hash+'&redirect=https://wrong.test'),'');
 }
 assert.equal(coachReturnFragment('#view=families&family='+rec(1)+'&field=approval'),'');
 assert.equal(coachReturnFragment('#view=plan&session=&section=attendance&seat='+rec(4)),'');
});
