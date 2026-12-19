const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');

function makeStorage(t){
  const db=new DatabaseSync(':memory:'),values=new Map();
  t.after(()=>db.close());
  return {
   sql:{exec(query,...args){
    let rows=[],written=0;
    if(!args.length&&query.includes(';'))db.exec(query);
    else{const stmt=db.prepare(query);if(stmt.columns().length)rows=stmt.all(...args);else written=Number(stmt.run(...args).changes);}
    return {toArray:()=>rows,rowsWritten:written};
   }},
   transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}},
   async get(key){return values.get(key);},
   async put(key,value){values.set(key,value);},
   async delete(key){values.delete(key);},
   async list({prefix='',startAfter='',limit=1000}={}){
    return new Map([...values].filter(([key])=>key.startsWith(prefix)&&key>startAfter).sort().slice(0,limit));
   },
   async setAlarm(value){this.nextAlarm=value;}
  };
 }

test('live coordinator cutover keeps Airtable until the prepared ledger is verified and survives a restart',async t=>{
 const [{AttendanceCoordinator},{importSnapshot},{exportCheckpoint},{gmailHost}]=await Promise.all([
  import('../private-attendance/cloudflare/production-worker.mjs'),import('../private-attendance/native-ledger.mjs'),
  import('../private-attendance/ledger-checkpoint.mjs'),import('../private-attendance/gmail-cloud.mjs')
 ]);
 const workers=new Map();
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fictional',AIRTABLE_CONFIG:'{}',
  ATTENDANCE_COORDINATOR:{idFromName:name=>name,get:name=>({fetch:(input,options)=>workers.get(name).fetch(input instanceof Request?input:new Request(input,options))})}};
 const coach='single-private-writer-v1',mailbox='private-gmail-ledger-v1',storage=makeStorage(t);
 const spawn=(id,store=makeStorage(t))=>{const worker=new AttendanceCoordinator({id,storage:store},env);workers.set(id,worker);return worker;};
 const workspace=spawn(coach),writer=spawn(mailbox,storage);
 const post=(target,route,body)=>workers.get(target).fetch(new Request('https://ledger-migration.internal/'+route,{method:'POST',body:JSON.stringify(body)}));
 const token='0'.repeat(32),move=(target,action,id)=>post(target,'cutover',{action,token,id});
 workspace.store.run('CREATE TABLE coach_pending_payments(id TEXT)');
 workspace.store.run("INSERT INTO coach_pending_payments VALUES ('pending')");
 assert.equal((await move(coach,'pause')).status,409);
 workspace.store.run('DELETE FROM coach_pending_payments');
 assert.equal((await move(coach,'pause')).status,200);
 assert.equal((await move(mailbox,'pause')).status,200);
 const list=()=>workers.get(mailbox).fetch(new Request('https://'+gmailHost+'/ledger-rows',{method:'POST',
  body:JSON.stringify({table:'families',fields:['Family']})}));
 assert.equal((await list()).status,503);
 assert.equal((await move(coach,'abort')).status,200);
 assert.equal((await move(coach,'pause')).status,200);
 const checked=new Date(Date.now()+1000).toISOString();
 const source=spawn('fixture-source');
 importSnapshot(source.store,{base:'appnaG94HQpEaRios',checked,tables:[{id:'families',name:'Families',
  fields:[{id:'name',name:'Family',type:'singleLineText'}],primaryFieldId:'name',expected:1,
  records:[{id:'rec00000000000001',createdTime:checked,cellValuesByFieldId:{name:'Fictional family'}}]}]});
 const copy=exportCheckpoint(source.store);
 const {mailboxQueueHash}=await import('../private-attendance/mailbox-cutover.mjs');
 const candidate='operations-ledger-candidate-'+copy.id;
 spawn(candidate);
 assert.equal((await post(candidate,'install',copy)).status,200);
 assert.equal((await move(mailbox,'enable',copy.id)).status,409);
 assert.equal((await post(mailbox,'prepare-writer',{id:copy.id,token,queueHash:mailboxQueueHash([])})).status,200);
 assert.equal((await move(coach,'enable',copy.id)).status,409);
 assert.equal((await move(mailbox,'enable',copy.id)).status,200);
 assert.equal((await move(coach,'abort')).status,409);
 assert.equal((await move(coach,'enable',copy.id)).status,200);
 delete env.AIRTABLE_TOKEN;
 spawn(mailbox,storage);
 const records=await list();
 assert.equal(records.status,200);
 assert.equal((await records.json())[0].fields.Family,'Fictional family');
 assert.equal((await (await move(mailbox,'status')).json()).phase,'native');
 spawn(mailbox,storage);
 assert.equal((await post(mailbox,'prepare-writer',{id:copy.id,queueHash:mailboxQueueHash([])})).status,403);
});

test('native camp placement discards stale workspace rosters across restart without losing scheduler issues',async t=>{
 const {AttendanceCoordinator}=await import('../private-attendance/cloudflare/production-worker.mjs');
 const {createRosterSnapshotStore}=await import('../private-attendance/owner-overview.mjs');
 const {gmailHost}=await import('../private-attendance/gmail-cloud.mjs');
 const config={baseId:'fixture-base',tables:{}};
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'false',
  LEDGER_DATA_PROVIDER:'native',ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_CONFIG:JSON.stringify(config),
  ATTENDANCE_COORDINATOR:{idFromName:name=>name}};
 const storage=makeStorage(t),id='single-private-writer-v1',worker=new AttendanceCoordinator({id,storage},env);
 const snapshot=createRosterSnapshotStore(worker.store,{...config,native:true});
 snapshot.save({sessions:[],observedAt:new Date().toISOString()});
 const invalidate=body=>worker.fetch(new Request('https://'+gmailHost+'/coach-roster-invalidate',{method:'POST',body:JSON.stringify(body)}));
 const issues=[{code:'SCHEDULER_REPORT'}];
 assert.equal((await invalidate({changed:false,issues})).status,200);
 assert.equal((await invalidate({camp:true,baseId:'another-club'})).ok,false);
 assert.ok(snapshot.read());
 assert.equal((await invalidate({camp:true,baseId:config.baseId})).status,200);
 assert.equal(snapshot.read(),null);
 let warm;
 worker.invalidateRoster=value=>{warm=value;};
 await invalidate({camp:true,baseId:config.baseId});
 assert.deepEqual(warm,{keepLastChecked:false});
 assert.deepEqual(JSON.parse(worker.store.get("SELECT value FROM runtime_state WHERE key='coach-roster-issues'").value),issues);
});

test('an interrupted writer preparation expires without switching providers',async t=>{
 const {AttendanceCoordinator}=await import('../private-attendance/cloudflare/production-worker.mjs');
 const id='private-gmail-ledger-v1',storage=makeStorage(t);
 await storage.put('ledger-cutover',{phase:'paused',token:'0'.repeat(32),pausedAt:Date.now()-301000});
 const worker=new AttendanceCoordinator({id,storage},{ATTENDANCE_COORDINATOR:{idFromName:name=>name}});
 const move=async action=>worker.fetch(new Request('https://ledger-migration.internal/cutover',
  {method:'POST',body:JSON.stringify({action,token:'1'.repeat(32)})}));
 assert.equal((await (await move('status')).json()).phase,'airtable');
 assert.equal((await move('pause')).status,200);
 assert.equal((await (await move('status')).json()).phase,'paused');
});

test('permanent roster sync has its own retrying alarm and updates the workspace cache',async t=>{
 const [{AttendanceCoordinator},{gmailHost}]=await Promise.all([
  import('../private-attendance/cloudflare/production-worker.mjs'),import('../private-attendance/gmail-cloud.mjs')
 ]);
 const workers=new Map();
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fictional',AIRTABLE_CONFIG:'{}',
  ATTENDANCE_COORDINATOR:{idFromName:name=>name,get:name=>({fetch:(input,options)=>workers.get(name).fetch(input instanceof Request?input:new Request(input,options))})}};
 const ledger=new AttendanceCoordinator({storage:makeStorage(t)},env);
 const timerStorage=makeStorage(t),timer=new AttendanceCoordinator({storage:timerStorage},env);
 const workspace=new AttendanceCoordinator({storage:makeStorage(t)},env);
 workers.set('private-gmail-ledger-v1',ledger);
 workers.set('coach-roster-scheduler-v1',timer);
 workers.set('single-private-writer-v1',workspace);
 let syncs=0,invalidations=0;
 ledger.rosterManager={
  async add(){return {saved:true,recurring:true,added:1};},
  async sync(){syncs++;return {added:1,issues:[{sessionId:'rec00000000000001',player:'Fictional',reason:'Permanent player needs roster review'}]};}
 };
 workspace.invalidateRoster=()=>{invalidations++;};
 const response=await ledger.fetch(new Request('https://'+gmailHost+'/coach-roster-add',{method:'POST',body:JSON.stringify({actor:'owner@example.test',input:{mode:'permanent'}})}));
 assert.equal(response.status,200);
 assert.equal(await timerStorage.get('roster-scheduler'),true);
 assert(timerStorage.nextAlarm>Date.now());
 await timer.alarm();
 assert.equal(syncs,1);assert.equal(invalidations,1);
 assert(timerStorage.nextAlarm>Date.now());
 const issue=workspace.store.get("SELECT value FROM runtime_state WHERE key='coach-roster-issues'");
 assert.equal(JSON.parse(issue.value)[0].reason,'Permanent player needs roster review');
 ledger.rosterManager.sync=async()=>{throw Error('fictional network failure');};
 await assert.rejects(timer.alarm(),/ROSTER_SYNC_FAILED/);
 assert(timerStorage.nextAlarm>Date.now(),'The next attempt is scheduled before a failed sync');
});

test('the production coordinator reads and writes a drop-in through Airtable',async t=>{
 const [{AttendanceCoordinator},{gmailHost}]=await Promise.all([
  import('../private-attendance/cloudflare/production-worker.mjs'),import('../private-attendance/gmail-cloud.mjs')
 ]);
 const rid=n=>'rec'+String(n).padStart(14,'0'),tid=n=>'tbl'+String(n).padStart(14,'0');
 const names=['sessions','players','families','programs','attendance','bookings','enrollments'];
 const ids=Object.fromEntries(names.map((name,index)=>[name,tid(index)]));
 const records={
  sessions:[{id:rid(1),fields:{Session:'Friday',Date:'2026-11-27','Session status':'Planned','Weekly program':[rid(9)]}}],
  players:[{id:rid(10),fields:{Player:'Fictional Player','Player status':'Active',Family:[rid(11)]}}],
  families:[{id:rid(11),fields:{Family:'Fictional Family'}}],
  programs:[{id:rid(9),fields:{Program:'Friday','Drop-in CAD':30}}],
  attendance:[],bookings:[],enrollments:[]
 };
 let next=100;
 const original=global.fetch;
 global.fetch=async(url,options={})=>{
  const name=names.find(key=>ids[key]===decodeURIComponent(new URL(url).pathname.split('/').pop()));
  assert(name,'The fixture permits only its Airtable tables');
  if(!options.method||options.method==='GET')return Response.json({records:records[name]});
  assert.equal(options.method,'PATCH');
  const payload=JSON.parse(options.body),key=payload.performUpsert.fieldsToMergeOn[0];
  const output=payload.records.map(item=>{
   let record=records[name].find(row=>row.fields[key]===item.fields[key]);
   if(!record){record={id:rid(next++),fields:{}};records[name].push(record);}
   Object.assign(record.fields,item.fields);
   return record;
  });
  return Response.json({records:output});
 };
 t.after(()=>{global.fetch=original;});
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
  ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fictional',
  AIRTABLE_CONFIG:JSON.stringify({baseId:'app00000000000000',tables:ids})};
 const worker=new AttendanceCoordinator({storage:makeStorage(t)},env);
 const call=(operation,input)=>worker.fetch(new Request('https://'+gmailHost+'/'+operation,{method:'POST',body:JSON.stringify({actor:'owner@example.test',input})}));
 const options=await call('coach-roster-options',{sessionId:rid(1)});
 assert.equal(options.status,200);
 assert.equal((await options.json()).players[0].name,'Fictional Player');
 const added=await call('coach-roster-add',{id:'00000000-0000-4000-8000-000000000001',sessionId:rid(1),playerId:rid(10),mode:'dropin',rateCents:3000});
 assert.equal(added.status,200);
 assert.equal(records.bookings[0].fields['Charge CAD'],30);
 assert.equal(records.attendance[0].fields['Attendance status'],'Not marked');
 assert.deepEqual(records.attendance[0].fields.Booking,[records.bookings[0].id]);
});
