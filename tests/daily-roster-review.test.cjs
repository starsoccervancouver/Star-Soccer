const {test}=require('node:test');
const assert=require('node:assert/strict');
const {install,id}=require('./daily-roster-fixture.cjs');
test('native family save replaces the missing field in the next desk read, without a refresh or consent change',async t=>{
 const pine=await install(t,'pine'),lake=await install(t,'lake');
 for(const app of [pine,lake]){
  const first=await app.desk(),second=await app.desk();
  assert.equal(second.rosterLastChecked,true);
  const missing=first.sessions[0].issues.find(i=>i.reason==='Parent email missing');
  assert(missing);
  assert.equal((await app.api('family-contact',app.edit)).status,200);
  app.restart();
  const refreshed=await app.desk();
  assert.equal(refreshed.sessions.some(s=>s.issues.some(i=>i.reason==='Parent email missing')),false);
  const check=refreshed.sessions[0].issues.find(i=>i.reason==='Parent email verification not recorded');
  assert.match(check.explanation,/correspondence/i);
  assert.match(check.explanation,/Calendar/);
  assert.notEqual(check.reviewKey,missing.reviewKey);
  assert.equal(missing.action.id,id(1));
  assert.equal(missing.action.field,'email');
  assert.equal(missing.action.table,'families');
  assert.equal(missing.action.playerId,id(2));
  assert.equal((await app.api('family-contact',app.edit)).status,200);
  assert.deepEqual(app.ledger.store.all('SELECT action FROM ol_event').map(r=>r.action),['family-contact-updated']);
  assert.equal((await app.api('family-contact',{...app.edit,contact:{...app.edit.contact,email:'different@example.test'}})).status,409);
  assert.equal((await app.api('family-contact',app.edit,app.coach)).status,403);
  const restricted=await app.desk(app.coach);
  assert.equal(restricted.sessions.length,1);
  assert.deepEqual(restricted.sessions[0].issues,[]);
  assert.doesNotMatch(JSON.stringify(restricted.sessions),/Guardian|verification|recordId|@|reviewKey/i);
 }
 assert.equal((await pine.api('desk',undefined,lake.owner)).status,401);
});
test('existing private bookings use their actual type, blank types open only the exact native record in this club',async t=>{
 const pine=await install(t,'pine'),lake=await install(t,'lake');
 const first=await pine.desk(),other=await lake.desk();
 const row=first.sessions.find(s=>s.id===id(3));
 assert.equal(row.players[0].kind,'private');
 assert.equal(row.players[0].status,'Booking confirmed');
 assert.equal(row.counts.confirmed,1);
 assert.equal(row.issues.some(issue=>issue.reason==='Booking type missing'),false);
 const blank=first.sessions.find(s=>s.id===id(4)).issues.find(issue=>issue.reason==='Booking type missing');
 assert.equal(blank.action.table,'bookings');
 assert.match(blank.explanation,/read-only/);
 assert.equal(blank.action.label,'View booking');
 assert.equal(blank.action.id,id(6));
 assert.match(blank.action.recordId,/^[0-9a-f]{32}$/);
 assert.equal(blank.action.sessionId,id(4));
 assert.equal(blank.action.attendanceId,id(8));
 assert.doesNotMatch(JSON.stringify(first.sessions),/airtable\.com|@pine\.test/);
 assert.equal(first.source,'Coach Desk');
 assert.notEqual(blank.action.recordId,other.sessions.find(s=>s.id===id(4)).issues.find(i=>i.reason==='Booking type missing').action.recordId);
 const query={view:'record',id:blank.action.recordId},path='v1/ledger/query';
 const response=await pine.api(path,query);
 assert.equal(response.status,200);
 assert.equal((await response.json()).record.source_id,id(6));
 assert.equal((await lake.api(path,query)).status,404);
 assert.equal((await pine.api(path,query,pine.coach)).status,403);
 assert.equal((await pine.api('roster-review/snooze',{keys:[blank.reviewKey],snoozed:true})).status,200);
 assert((await pine.desk()).reviewSnoozes.includes(blank.reviewKey));
 assert.equal((await lake.api('roster-review/snooze',{keys:[blank.reviewKey],snoozed:true})).status,409);
 assert.equal((await pine.api('roster-review/snooze',{keys:[blank.reviewKey],snoozed:false})).status,200);
 assert.equal(pine.calls.filter(call=>call==='/ledger-roster').length,1);
 assert.equal(pine.calls.includes('/ledger-rows'),false);
});

test('only an explicit weekly exclusion moves a pass date across a holiday, independent of other programmes',async()=>{
 const training=require('../training.js'),signup=require('../weekly-signup.js');
 const {buildOwnerOverview}=await import('../private-attendance/owner-overview.mjs');
 const now=new Date('2026-12-15T20:00:00.000Z'),program=id(10),group=training.getSession('friday');
 const dates=['2026-12-18','2026-12-25','2027-01-01','2027-01-08','2027-01-15','2027-01-22'];
 // Independently authored fixture. The same day includes an unrelated camp.
 function scheduled(cancelled){
  const sessions=dates.map((date,i)=>({id:id(i+1),fields:{Session:'Friday skills',Date:date,Time:'4 PM–5 PM',
   'Session status':cancelled.includes(date)?'Cancelled':'Planned','Weekly program':[program]}}));
  sessions.push({id:id(8),fields:{Session:'Winter camp',Date:dates[1],Time:'9 AM–11 AM',
   'Session status':'Planned','Weekly program':[id(11)]}});
  const report=buildOwnerOverview({sessions,players:[],families:[],bookings:[],attendance:[],enrollments:[],registrations:[]},now.toISOString());
  return report.sessions.filter(s=>s.programId===program&&s.status==='Planned').map(s=>s.date).slice(0,4);
 }
 const plan=signup.passPlan(group.id,dates[0],now);
 const published=group.excludedDates.filter(date=>dates.includes(date));
 assert.deepEqual(plan.dates,scheduled(published));
 // Simulate a separate closure decision without editing the catalog or any roster.
 const excludedDates=['2026-12-25','2027-01-01'];
 const pass=training.choice(group.id,'pass4',dates[0]);
 const simulated=training.bookChoice({...pass,session:{...pass.session,excludedDates}},dates[0],group.minAge,now);
 assert.deepEqual(simulated.dates,scheduled(excludedDates));
 assert.deepEqual(simulated.dates,[dates[0],dates[3],dates[4],dates[5]]);
 const discrepancy=plan.dates.filter(date=>!scheduled(excludedDates).includes(date));
 assert.deepEqual(discrepancy,excludedDates.filter(date=>!published.includes(date)));
 assert.deepEqual(signup.passPlan(group.id,dates[0],now),plan);
});

test('a delayed roster read rejoins the newer saved revision, including a simultaneous refresh',async()=>{
 const {createOverviewCache}=await import('../private-attendance/owner-overview.mjs');
 const jobs=[],writes=[];
 const cache=createOverviewCache(()=>new Promise(resolve=>jobs.push(resolve)),Date.now,{save:value=>writes.push(value)});
 const old=cache.read({refresh:true});
 cache.invalidate();
 const fresh=cache.read({refresh:true}),snapshot={observedAt:new Date().toISOString(),sessions:[]};
 jobs[0]({...snapshot,sessions:[{issues:['old'],players:[]}]});
 jobs[1](snapshot);
 assert.equal(await old,snapshot);assert.equal(await fresh,snapshot);
 assert.deepEqual(writes,[snapshot]);
});

test('address verification, weekly choice and Calendar ownership are independent and snoozes keep their original identity',async()=>{
 const {buildOwnerOverview,rosterReviewKey}=await import('../private-attendance/owner-overview.mjs');
 const row=(n,fields)=>({id:id(n),fields});
 const address='guardian@pine.test',family={Email:address,'Roster verified email':address};
 const attendance={Session:[id(1)],Player:[id(2)],Enrollment:[id(4)],'Coverage state':'Active','RSVP Reminders':[id(6)]};
 const enrollment={'Enrollment status':'Active',Player:[id(2)],Family:[id(3)],'Weekly attendance email preference':'Unknown'};
 const reminder={'Send status':'Scheduled'};
 const tables={sessions:[row(1,{Session:'Friday',Date:'2030-07-05',Time:'4 PM','Weekly program':[id(8)]})],
  players:[row(2,{Player:'Trainee',Family:[id(3)]})],families:[row(3,family)],bookings:[],registrations:[],
  enrollments:[row(4,enrollment),row(5,{...enrollment,'Weekly attendance email preference':'Opted out','Weekly program':[id(9)]})],
  attendance:[row(7,attendance)],reminders:[row(6,reminder)]};
 const source={baseId:'app00000000000002',tables:Object.fromEntries(Object.keys(tables).map((name,i)=>[name,'tbl'+String(i).padStart(14,'0')]))};
 function read(native,verified={}){
  return buildOwnerOverview(tables,'2030-07-03T12:00:00.000Z',verified,{...source,native}).sessions[0];
 }
 const ledger=read(true),legacy=read(false);
 const hold=ledger.issues.find(i=>i.reason.includes('Calendar RSVP'));
 assert.equal(hold.action.id,id(7));
 assert.equal(hold.reviewKey,rosterReviewKey(legacy,legacy.issues.find(i=>i.reason==='Legacy Calendar workflow')));
 assert.equal(ledger.issues.find(i=>i.reason.startsWith('Weekly check-in')).action.id,id(4));
 assert.match(ledger.issues.find(i=>i.reason.startsWith('Weekly check-in')).explanation,/read-only/);
 assert(!ledger.issues.some(i=>i.reason.startsWith('Parent email')));
 reminder['Send status']='Skipped';
 enrollment['Weekly attendance email preference']='Enabled';
 assert.deepEqual(read(true).issues.map(i=>i.reason),['Weekly RSVP recipient needs owner review']);
 const approved={[id(3)]:{email:address,evidence:'Fixture approval'}};
 assert.deepEqual(read(true,approved).issues,[]);
 family.Email='updated@pine.test';
 assert.deepEqual(read(true,approved).issues.map(i=>i.reason),['Parent email verification not recorded']);
 assert.equal(approved[id(3)].email,address);
 assert.equal(enrollment['Weekly attendance email preference'],'Enabled');
});
