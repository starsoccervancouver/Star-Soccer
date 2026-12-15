const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');

test('scheduled native backup round trips current records and pending email work into a fresh database',async t=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {initializeLedger}=await import('../private-attendance/native-ledger.mjs');
 const {exportCheckpoint}=await import('../private-attendance/ledger-checkpoint.mjs');
 const {createSharedLedgerQueue}=await import('../private-attendance/shared-ledger-queue.mjs');
 const {restoreLedgerBackup,storeLedgerBackup}=await import('../private-attendance/ledger-backup.mjs');
 const source=openStore(),restored=openStore(),unused=openStore();
 t.after(()=>{source.close();restored.close();unused.close();});
 initializeLedger(source);
 const day='2026-12-15', at=day+'T11:45:00Z',secret=randomBytes(32).toString('base64url');
 const schema=[{name:'Players',id:'players',fields:[{id:'name',name:'Player',type:'singleLineText'}],primaryFieldId:'name',expected:1}];
 source.run('INSERT INTO ol_import VALUES(?,?,?,?)','original','appnaG94HQpEaRios',at,JSON.stringify(schema));
 source.run('INSERT INTO ol_catalog VALUES(?,?,?)','Players','players',1);
 for(const name of ['Original fixture','Native addition'])source.run('INSERT INTO ol_record VALUES(?,?,?,?,?,?,?,?)',
  name,'Players','id-'+name,at,name,'Active',day,JSON.stringify({name}));
 source.run('INSERT INTO ol_link VALUES(?,?,?)','Native addition','test link','Original fixture');
 source.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','event','fixture actor','test change',at,'Native addition','{}');
 const state=new Map([['scan',{history:'fixture'}],['q:fixture',true],['mail-drafts:lock:Confirmation:fixture',{draftId:'fixture-draft'}],
  ['refresh','fixture-oauth-secret'],['staff_sessions','fixture-session']]);
 const storage={get:async k=>state.get(k),list:async({prefix,startAfter='',limit})=>new Map([...state].filter(([k])=>k.startsWith(prefix)&&k>startAfter).sort().slice(0,limit))};
 const items=new Map();
 let writes=0;
 const one=(bytes,options)=>({size:bytes.length,customMetadata:options.customMetadata,arrayBuffer:async()=>bytes});
 const bucket={get:async k=>items.get(k),head:async k=>items.get(k),put:async(k,bytes,options)=>{
  assert.equal(options.onlyIf.etagDoesNotMatch,'*');assert.equal(items.has(k),false);
  writes++;items.set(k,one(bytes,options));return {key:k};
 }};
 const args={db:source,storage,bucket,secret,scheduledTime:Date.parse(at),now:new Date(at)};
 const first=await storeLedgerBackup(args),again=await storeLedgerBackup(args);
 assert.deepEqual(first,{slot:day,reused:false,records:2,relationships:1});
 assert.deepEqual(again,{...first,reused:true});assert.equal(writes,1);
 const object=[...items.values()][0],bytes=await object.arrayBuffer();
 assert.equal(bytes.includes(Buffer.from('Native addition')),false);
 const result=await restoreLedgerBackup({db:restored,bytes,secret});
 assert.deepEqual(result,{createdAt:new Date(at).toISOString(),records:2,relationships:1,journal:1,balances:0,receipts:0,queueEntries:3});
 assert.deepEqual(exportCheckpoint(restored),exportCheckpoint(source));
 assert.deepEqual(await createSharedLedgerQueue(restored).get('mail-drafts:lock:Confirmation:fixture'),{draftId:'fixture-draft'});
 assert.equal(await createSharedLedgerQueue(restored).get('refresh'),undefined);
 assert.equal(await createSharedLedgerQueue(restored).get('staff_sessions'),undefined);
 await assert.rejects(restoreLedgerBackup({db:restored,bytes,secret}));
 const corrupt=Buffer.from(bytes);corrupt[corrupt.length-1]^=1;
 await assert.rejects(restoreLedgerBackup({db:unused,bytes:corrupt,secret}));
 await assert.rejects(restoreLedgerBackup({db:unused,bytes,secret:randomBytes(32).toString('base64url')}));
 assert.equal(unused.get("SELECT name FROM sqlite_master WHERE name='ol_import'"),undefined);
});

test('restoring preserves consecutive edits in commit order even when journal keys sort backwards',async t=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot,nativeId}=await import('../private-attendance/native-ledger.mjs');
 const {nativeFamilyContacts}=await import('../private-attendance/native-family-contact.mjs');
 const {captureLedgerBackup,restoreLedgerBackup}=await import('../private-attendance/ledger-backup.mjs');
 const {exportCheckpoint}=await import('../private-attendance/ledger-checkpoint.mjs');
 const {snapshot,rec}=require('./daily-payment-fixture.cjs');
 for(const name of ['Pine','Lake']){
  const db=openStore(),copy=openStore(),secret=randomBytes(32).toString('base64url');
  t.after(()=>{db.close();copy.close();});
  const seed=snapshot(name);
  // This ledger format pins one schema. All records and storage here are in memory.
  seed.base='appnaG94HQpEaRios';
  seed.tables[0].fields.push(...['Email','Phone'].map(id=>({name:id,id,type:'singleLineText'})));
  importSnapshot(db,seed);
  const row=nativeId(seed.base,'Families',rec(1)),actor={role:'owner'};
  for(const [key,value] of [['z','first'],['a','latest']]){
   const after={name:name+' Guardian',email:value+'@'+name.toLowerCase()+'.test',phone:''};
   db.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)',key,'fixture','family-contact-updated','2026-12-15T09:01:02.000Z',row,JSON.stringify({after}));
  }
  const before=nativeFamilyContacts(db).read(actor,rec(1));
  const bytes=await captureLedgerBackup({db,storage:{get:async()=>undefined,list:async()=>new Map()},secret});
  await restoreLedgerBackup({db:copy,bytes,secret});
  assert.deepEqual(nativeFamilyContacts(copy).read(actor,rec(1)),before);
  assert.deepEqual(exportCheckpoint(copy),exportCheckpoint(db));
 }
});

test('only the configured schedule can call the private mailbox backup and it exposes no public route',async()=>{
 const {default:worker}=await import('../private-attendance/cloudflare/production-worker.mjs');
 const {nativeBackupCron}=await import('../private-attendance/ledger-backup.mjs');
 let calls=0;
 const time=Date.now();
 const env={NATIVE_LEDGER_BACKUP:'true',ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',ADMIN_KEY:'test',COOKIE_KEY:'test',AIRTABLE_CONFIG:'{}',
  ATTENDANCE_COORDINATOR:{idFromName:name=>name,get:name=>({fetch:async(url,options)=>{
   calls++;
   assert.equal(name,'private-gmail-ledger-v1');
   assert.equal(url,'https://ledger-migration.internal/native-backup');
   assert.deepEqual(JSON.parse(options.body),{scheduledTime:time});
   return Response.json({records:2,relationships:1});
  }})}};
 await worker.scheduled({cron:'* * * * *',scheduledTime:time},env);
 assert.equal((await worker.fetch(new Request('https://ledger-migration.internal/native-backup',{method:'POST'}),env)).status,404);
 assert.equal(calls,0);
 await worker.scheduled({cron:nativeBackupCron,scheduledTime:time},env);
 assert.equal(calls,1);
});
