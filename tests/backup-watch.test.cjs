const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {snapshot}=require('./daily-payment-fixture.cjs');
const lib=()=>import('../private-attendance/backup-watch.mjs');
function memory(){
 const state=new Map();
 return {get:k=>state.get(k),put:(k,v)=>state.set(k,v),delete:k=>state.delete(k),
  setAlarm:v=>state.set('alarm',v),getAlarm:()=>state.get('alarm'),deleteAlarm:()=>state.delete('alarm')};
}
async function fixture(){
 const {openStore}=await import('../private-attendance/sqlite-store.mjs');
 const {importSnapshot}=await import('../private-attendance/native-ledger.mjs');
 const {captureLedgerBackup}=await import('../private-attendance/ledger-backup.mjs');
 const source=openStore(),secret=randomBytes(32).toString('base64url');
 const when='2026-12-29T11:45:24Z';
 const input=snapshot('Fake');
 input.base='appnaG94HQpEaRios';
 try{
  importSnapshot(source,input);
  const record=source.get('SELECT id FROM ol_record LIMIT 1').id;
  source.run('INSERT INTO ol_event VALUES(?,?,?,?,?,?)','event','fixture actor','test change',when,record,'{}');
  const storage={get:async()=>undefined,list:async()=>new Map()};
  const bytes=await captureLedgerBackup({db:source,storage,secret,now:new Date(when)});
  const prior=key=>({key,size:1668196,customMetadata:{sha256:'7d6a781e117bb3a2b5b4229d1de2d9cc8614b9b7190fb87980011f5a164ead79'}});
  const object=key=>({key,uploaded:new Date(when),size:bytes.length,
   customMetadata:{sha256:createHash('sha256').update(bytes).digest('hex')},arrayBuffer:async()=>bytes});
  return {NATIVE_LEDGER_BACKUP:'true',NATIVE_LEDGER_BACKUP_KEY:secret,NATIVE_LEDGER_BACKUPS:{head:prior,get:object}};
 }finally{source.close();}
}
test('in-memory SQLite restores and validates a new backup without touching a live DB',async()=>{
 const {verifyMorning,due}=await lib(),env=await fixture();
 const SQL=await require('sql.js')(),{withMemoryDatabase}=await import('../private-attendance/restore-memory.mjs');
 const open=f=>withMemoryDatabase(SQL,f);
 const first=await verifyMorning(env,open,due);
 assert.equal(first.receipts,1);assert.equal(first.journal,1);assert.ok(first.relationships>0);
 assert.deepEqual(await verifyMorning(env,open,due),first);
 const b=env.NATIVE_LEDGER_BACKUPS;
 const check=async(change,reason)=>assert.rejects(verifyMorning({...env,NATIVE_LEDGER_BACKUPS:{...b,...change}},open,due),{message:reason});
 await check({get:()=>null},'MISSING');
 await check({get:k=>({...b.get(k),uploaded:new Date(due-86400000)})},'STALE');
 await check({get:k=>({...b.get(k),customMetadata:{}})},'DAMAGED');
 await check({head:()=>null},'PREVIOUS');
 await assert.rejects(verifyMorning({...env,NATIVE_LEDGER_BACKUP:'false'},open,due),/ACCESS/);
 await assert.rejects(verifyMorning({...env,NATIVE_LEDGER_BACKUP_KEY:'invalid'},open,due),/RESTORE/);
});
test('alarm works once across retries and restarts, silent after a transient failure',async()=>{
 const {arm,attempt,due}=await lib(),store=memory();
 const initial=await arm(store,due-500000);
 assert.equal(initial.at,due);assert.deepEqual(await arm(store,due-1000),initial);
 let calls=0,alerts=0;
 const run=at=>attempt(store,async()=>{if(!calls++)throw Error('MISSING');return {records:5};},()=>alerts++,at);
 await run(due-1);assert.equal(calls,0);
 await run(due);assert.equal(store.getAlarm(),due+120000);
 await run(due+1);assert.equal(calls,1);
 await run(due+120000);await run(due+240000);
 assert.equal((await arm(store,due+300000)).status,'verified');
 assert.equal(store.getAlarm(),undefined);assert.equal(calls,2);assert.equal(alerts,0);
});
test('a persistent error sends one fixed owner alert and never includes raw failure details',async()=>{
 const {arm,attempt,due,backupOwnerAlert}=await lib(),store=memory(),mail=memory();
 await arm(store,due-5000);
 let posts=0;
 const notify=code=>backupOwnerAlert({storage:mail,code,now:due+300000,profile:()=>({emailAddress:'Romeo@starsoccer.ca'}),
  sent:()=>({}),post:raw=>{
   const message=Buffer.from(raw,'base64url').toString();
   assert.deepEqual(message.match(/^(?:To|Cc|Bcc):.*$/gmi),['To: romeo@starsoccer.ca']);
   assert.doesNotMatch(message,/private example/);posts++;return Response.json({id:'mail-id'});
  }});
 for(let i=0;i<6;i++)await attempt(store,async()=>{throw Error('private example');},notify,due+i*120000);
 assert.equal(store.get('check').delivered,true);assert.equal(store.get('check').reason,'ACCESS');
 assert.equal(store.getAlarm(),undefined);
 await notify('ACCESS');assert.equal(posts,1);
});
test('an ambiguous Gmail response is reconciled and owner identity must match',async()=>{
 const {due,backupOwnerAlert}=await lib(),storage=memory();
 let sent=false,count=0;
 const input={storage,now:due+300000,code:'RESTORE',profile:()=>({emailAddress:'other@example.test'}),
  sent:()=>sent?{messages:[{id:'id'}]}:{},post:()=>{count++;throw Error('timeout');}};
 await assert.rejects(backupOwnerAlert(input),/WRONG_MAILBOX/);assert.equal(count,0);
 input.profile=()=>({emailAddress:'romeo@starsoccer.ca'});
 await assert.rejects(backupOwnerAlert(input),/timeout/);
 assert.equal((await backupOwnerAlert(input)).delivered,false);
 sent=true;assert.equal((await backupOwnerAlert(input)).delivered,true);assert.equal(count,1);
 assert.equal((await backupOwnerAlert({...input,code:'verified'})).delivered,false);
});
test('recovery re-arms interrupted attempts and never turns a committed success into a failure',async()=>{
 const {arm,attempt,due}=await lib(),store=memory();
 store.put('check',{status:'running',attempts:1,next:due+120000});
 await arm(store,due+1000);
 assert.equal(store.getAlarm(),due+120000);
 store.deleteAlarm=()=>{throw Error('interrupted');};
 await assert.rejects(attempt(store,()=>({records:5}),assert.fail,due+120000),/interrupted/);
 await attempt(store,assert.fail,assert.fail,due+240000);
 assert.equal(store.get('check').status,'verified');
 assert.equal(store.get('check').terminal,true);
});
test('a failure uses the native mailbox only, with a fixed recipient and no live network',async()=>{
 const {createCloudMail}=await import('../private-attendance/gmail-cloud.mjs');
 const {due}=await lib(),store=memory(),baseId='appnaG94HQpEaRios';
 const env={AIRTABLE_CONFIG:JSON.stringify({baseId}),LEDGER_DATA_PROVIDER:'native',
  COACH_MAIN_ORIGIN:'https://starsoccer.ca',LIVE_EMAIL_SENDS:'false',COOKIE_KEY:'fixture'};
 const key=createHash('sha256').update('gmail-offline-v1:'+env.COOKIE_KEY).digest();
 const iv=randomBytes(12),cipher=require('node:crypto').createCipheriv('aes-256-gcm',key,iv);
 const data=Buffer.concat([cipher.update('fixture'),cipher.final()]);
 store.put('refresh',[iv,cipher.getAuthTag(),data].map(v=>v.toString('base64url')).join('.'));
 const calls=[];
 const mail=createCloudMail(store,env,{clock:()=>due+300000,nativeLedger:{baseId,nativeCampPlacement:true},nativeEvent:assert.fail,
  fetchFn:async(url,options)=>{
   const u=new URL(url);calls.push(u.pathname);
   if(u.href==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fixture'});
   assert.equal(u.origin,'https://gmail.googleapis.com');
   if(u.pathname.endsWith('/profile'))return Response.json({emailAddress:'romeo@starsoccer.ca'});
   if(u.pathname.endsWith('/messages')){
    assert.match(u.searchParams.get('q'),/^in:sent rfc822msgid:native-restore-check-20261229@starsoccer\.ca$/);
    return Response.json({});
   }
   assert.equal(u.pathname,'/gmail/v1/users/me/messages/send');
   const raw=Buffer.from(JSON.parse(options.body).raw,'base64url').toString();
   assert.deepEqual(raw.match(/^(?:To|Cc|Bcc):.*$/gmi),['To: romeo@starsoccer.ca']);
   assert.match(raw,/archive is missing/);return Response.json({id:'fixture'});
  }});
 assert.equal((await mail.backupFailure('MISSING')).delivered,true);
 assert.equal((await mail.backupFailure('MISSING')).delivered,true);
 assert.equal(calls.length,4);
});
