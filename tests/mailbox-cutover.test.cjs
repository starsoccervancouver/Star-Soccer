const test=require('node:test');
const assert=require('node:assert/strict');

test('private mailbox rehearsal restores pending claims exactly and reports history differences',async()=>{
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot}=await import('../private-attendance/native-ledger.mjs');
 const {exportCheckpoint}=await import('../private-attendance/ledger-checkpoint.mjs');
 const {mailboxQueueHash,matchingMailboxHistory,pendingLedgerWrites,rehearseMailboxRestore}=await import('../private-attendance/mailbox-cutover.mjs');
 const {checkSharedWorker}=await import('../private-attendance/shared-worker-check.mjs');
 const source=openStore(),destination=openStore(),checked='2026-12-11T12:00:00Z';
 const fields={'Email key':'Confirmation:fixture',Status:{name:'Draft'},'Gmail draft ID':'draft-fixture'};
 try{
  importSnapshot(source,{base:'appnaG94HQpEaRios',checked,tables:[{name:'Email Draft Log',id:'draft-log',
   primaryFieldId:'Email key',expected:1,fields:Object.keys(fields).map(name=>({id:name,name,type:name==='Status'?'singleSelect':'singleLineText'})),
   records:[{id:'existing',createdTime:checked,cellValuesByFieldId:fields}]},
   {name:'Website Registrations',id:'registrations',primaryFieldId:'name',expected:1,
    fields:[{id:'name',name:'Reference',type:'singleLineText'},{id:'gmail',name:'Source Gmail ID',type:'singleLineText'}],
    records:[{id:'registration',createdTime:checked,cellValuesByFieldId:{name:'Example registration',gmail:'1a234567890abcdef'}}]},
   {name:'Families',id:'families',primaryFieldId:'name',expected:0,fields:[{id:'name',name:'Family',type:'singleLineText'}],records:[]}]});
  const entries=[['scan',{cursor:'a'}],['mail-drafts:lock:Confirmation:fixture',{phase:'requested'}],['q:pending',true]];
  const history=[{id:'existing',fields:{...fields,Status:'Sent'}},{id:'new',fields:{...fields,Status:'Draft'}}];
  const request={copy:exportCheckpoint(source),entries,queueHash:mailboxQueueHash(entries),history};
  const result=await rehearseMailboxRestore(destination,request);
  assert.equal(result.queuedRecords,3);
  assert.deepEqual(result.history,{live:2,imported:1,missing:1,changed:1,extra:0,duplicateKeys:1,duplicateDraftIds:1,duplicateSentIds:0});
  assert.equal(matchingMailboxHistory(result.history),false);
  assert.equal(matchingMailboxHistory({live:1,imported:1,missing:0,changed:0,extra:0,duplicateKeys:0,duplicateDraftIds:0,duplicateSentIds:0}),true);
  destination.run('CREATE TABLE booking_payment_commands(done INTEGER, private_payload TEXT)');
  destination.run('INSERT INTO booking_payment_commands VALUES (0,?),(1,?)','pending fixture','finished fixture');
  assert.deepEqual(pendingLedgerWrites(destination,'mailbox'),{paymentWrites:1,rosterWrites:0,familyTransfers:0});
  assert.deepEqual(await rehearseMailboxRestore(destination,request),result);
  const worker={probe:'a'.repeat(32),queueHash:request.queueHash};
  await assert.rejects(()=>checkSharedWorker(destination,{...worker,role:'mailbox'}),/out of sequence/);
  assert.deepEqual(await checkSharedWorker(destination,{...worker,role:'coach'}),{directoryEntries:0});
  await assert.rejects(()=>checkSharedWorker(destination,{...worker,role:'coach'}),/already claimed/);
  assert.deepEqual(await checkSharedWorker(destination,{...worker,role:'mailbox'}),{queueEntries:3,draftRecords:1});
  assert.deepEqual(await checkSharedWorker(destination,{...worker,role:'studio'}),{lookupChecked:true,sharedWritesConfirmed:true});
  assert.deepEqual(await rehearseMailboxRestore(destination,request),result);
  await assert.rejects(()=>rehearseMailboxRestore(destination,{...request,entries:[]}),/checksum mismatch/);
  assert.equal(destination.get('SELECT count(*) AS n FROM ledger_queue').n,3);
 }finally{source.close();destination.close();}
});
