const {test}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
// Build once in the test command, before parallel workers import shared assets.
const loaded=import('../private-attendance/cloudflare/production-worker.mjs');
const fid=n=>'fld'+String(n).padStart(14,'0');
test('a background balance check can finish during roster loading and writes retain their order',async()=>{
 const {AttendanceCoordinator}=await loaded;
 const storage={sql:{exec(){}},transactionSync(){}};
 const main='https://starsoccer.ca',legacy='https://attendance.starsoccer.ca';
 const worker=new AttendanceCoordinator({storage},{COACH_MAIN_ORIGIN:main,COACH_ORIGIN:legacy});
 worker.handler=()=>{}; // The first request still initializes the real worker exclusively.
 const releaseRoster=Promise.withResolvers(),releasePayment=Promise.withResolvers(),started=[];
 worker.handle=async request=>{
  const action=new URL(request.url).pathname.split('/').at(-1);started.push(action);
  if(action==='desk')await releaseRoster.promise;
  if(action==='booking-payment')await releasePayment.promise;
  return new Response();
 };
 const roster=worker.fetch(new Request(main+'/coachdesk/api/desk'));
 const balances=worker.fetch(new Request(main+'/coachdesk/api/session-books',{method:'POST',headers:{'X-Coach-Refresh':'unpaid'}}));
 const details=worker.fetch(new Request(main+'/coachdesk/api/session-books',{method:'POST',headers:{'X-Coach-Balance':'booking-rec00000000000001'}}));
 const payment=worker.fetch(new Request(main+'/coachdesk/api/booking-payment',{method:'POST'}));
 const nextSignIn=worker.fetch(new Request(legacy+'/workspace/api/bootstrap',{headers:{'X-Coach-Start':'balances-first'}}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,['desk','session-books','session-books']);
 assert.equal((await balances).status,200);
 assert.equal((await details).status,200);
 releaseRoster.resolve();await roster;
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(started,['desk','session-books','session-books','booking-payment']);
 releasePayment.resolve();await Promise.all([payment,nextSignIn]);
 assert.equal(started.at(-1),'bootstrap');
});
test('reopening sees all accepted payments while ledger writes remain in order',async()=>{
 const {AttendanceCoordinator}=await loaded,origin='https://starsoccer.ca',kept=[];
 const worker=new AttendanceCoordinator({storage:{sql:{exec(){}},transactionSync(){}},waitUntil:p=>kept.push(p)},{COACH_MAIN_ORIGIN:origin});
 worker.handler=()=>{};
 const release=[Promise.withResolvers(),Promise.withResolvers()],accepted=[],writing=[];
 worker.handle=async(request,onAccepted)=>{
  if(onAccepted){
   const i=accepted.length;accepted.push(i);
   await onAccepted();writing.push(i);await release[i].promise;
  }
  return Response.json({accepted,writing});
 };
 const payment=()=>worker.fetch(new Request(origin+'/coachdesk/api/booking-payment',{method:'POST'}));
 const first=payment(),second=payment();
 const open=()=>worker.fetch(new Request(origin+'/coachdesk/api/bootstrap',{headers:{'X-Coach-Start':'balances-first','X-Coach-Overview':'unpaid','X-Coach-Desk':'full'}}));
 const snapshot=await (await open()).json();
 assert.deepEqual(snapshot,{accepted:[0,1],writing:[0]});
 assert.deepEqual(await (await open()).json(),snapshot);
 assert.equal(kept.length,2);
 release[0].resolve();await first;release[1].resolve();await second;
 assert.deepEqual(writing,[0,1]);
});
test('production Worker remains closed without the complete approved configuration',async()=>{const {default:worker}=await loaded;let touched=false;const r=await worker.fetch(new Request('https://attendance.starsoccer.ca/respond'),{ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',ATTENDANCE_COORDINATOR:{idFromName(){touched=true;}}});assert.equal(r.status,503);assert.equal(touched,false);assert.equal((await r.json()).draftOnly,true);});
function coordinatorFixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());const sql={exec(query,...args){let rows=[],written=0;if(!args.length&&query.includes(';'))db.exec(query);else{const stmt=db.prepare(query);if(stmt.columns().length)rows=stmt.all(...args);else written=Number(stmt.run(...args).changes);}return {toArray:()=>rows,rowsWritten:written};}};
 const storage={sql,get:async()=>undefined,transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const config={baseId:'app00000000000000',tables:Object.fromEntries(['attendance','enrollments','sessions','players','families','bookings','registrations'].map((k,i)=>[k,'tbl'+String(i).padStart(14,'0')])),rsvpFields:{rsvpStatus:fid(1),rsvpUpdatedAt:fid(2),rsvpNotes:fid(3),player:fid(4),session:fid(5)},preferenceFields:{player:fid(6),family:fid(7),preference:fid(8),updatedAt:fid(9)},exclusiveWriter:true,handoffEvidence:'fictional test fixture only'};
 return {storage,config,db};
}
test('Durable Object initializes shared SQL schema and exposes no public coach or admin roster',async t=>{
 const {AttendanceCoordinator}=await loaded,{storage,config,db}=coordinatorFixture(t);
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'false',ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fictional-test',AIRTABLE_CONFIG:JSON.stringify(config)};
 const worker=new AttendanceCoordinator({storage},env),origin='https://attendance.starsoccer.ca';
 const responses=await Promise.all(['/health','/coach','/api/dashboard','/respond'].map(path=>worker.fetch(new Request(origin+path))));assert.deepEqual(responses.map(r=>r.status),[200,404,404,200]);const html=await responses[3].text();assert(!html.includes('Fictional local preview'));assert(html.includes('Confirm response'));assert.equal(db.prepare('SELECT COUNT(*) AS n FROM responses').get().n,0);
 const bootstrap=await worker.fetch(new Request(origin+'/api/bootstrap'));assert.equal(bootstrap.status,200);assert.match(bootstrap.headers.get('set-cookie'),/Secure/);
});

test('both private owner addresses can read the operations report without giving the legacy address Gmail controls',async t=>{
 const {AttendanceCoordinator}=await loaded,{storage,config,db}=coordinatorFixture(t);
 const legacy='https://attendance.starsoccer.ca/workspace',canonical='https://starsoccer.ca/coachdesk';
 const operations=[],report={lines:[{group:'Sessions',text:'Fixture summary'}],items:[]};
 const env={ATTENDANCE_MODE:'live',LIVE_EMAIL_SENDS:'false',OWNER_APPROVED:'true',LIVE_AIRTABLE_WRITES:'true',
   ADMIN_KEY:'a'.repeat(43),COOKIE_KEY:'b'.repeat(43),AIRTABLE_TOKEN:'fixture',AIRTABLE_CONFIG:JSON.stringify(config),
   COACH_DASHBOARD_ENABLED:'true',COACH_MAIN_ORIGIN:'https://starsoccer.ca',COACH_MAIN_PATH:'/coachdesk',
   COACH_MAIN_SIGNIN_READY:'true',GOOGLE_CLIENT_ID:'fixture.apps.googleusercontent.com',GOOGLE_CLIENT_SECRET:'fictional-secret-for-test-only',
   ATTENDANCE_COORDINATOR:{idFromName:name=>name,get(name){
     assert.equal(name,'private-gmail-ledger-v1');
     return {async fetch(url,options){
       assert.equal(new URL(url).pathname,'/owner-workflows');
       operations.push(JSON.parse(options.body));
       return Response.json(report);
     }};
   }}};
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({records:[]});
 t.after(()=>{globalThis.fetch=originalFetch;});
 const worker=new AttendanceCoordinator({storage},env);
 const read=(base,path,cookie)=>worker.fetch(new Request(base+'/api/'+path,{headers:cookie?{cookie}:undefined}));
 assert.equal((await read(legacy,'owner-workflows')).status,401);
 const owner='starsoccervancouver@gmail.com',other='coach@example.test';
 db.prepare('INSERT INTO coach_users(email,name,role,created_at) VALUES(?,?,?,?)').run(other,'Fixture coach','coach',new Date().toISOString());
 function cookieFor(email){
   const {createHash,randomBytes}=require('node:crypto'),token=randomBytes(32).toString('base64url');
   const version=db.prepare('SELECT session_version FROM coach_users WHERE email=?').get(email).session_version;
   db.prepare('INSERT INTO staff_sessions VALUES(?,?,?,?,?)').run(createHash('sha256').update(token).digest('hex'),email,version,'csrf',Date.now()+60000);
   return '__Host-ss_staff='+token;
 }
 const ownerCookie=cookieFor(owner),coachCookie=cookieFor(other);
 for(const base of [legacy,canonical]){
   assert.equal((await read(base,'owner-workflows',coachCookie)).status,403);
   const response=await read(base,'owner-workflows',ownerCookie);
   assert.equal(response.status,200);
   assert.deepEqual(await response.json(),report);
 }
 assert.equal(operations.length,2);
 assert.equal((await read(legacy,'gmail-sync/status',ownerCookie)).status,404);
});
